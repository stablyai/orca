import { isNativeChatAgent } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { ResetContinueNoResetReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from '../../telemetry/client'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import { ACP_PROMPT_TURN_PREFIX } from '../timeline/acp-prompt-turns'

const RESET_READ_TIMEOUT_MS = 5_000

/** Fills a limit row's missing reset from the agent that hit it; the turn's end never waits. */
export function readAcpUsageLimitReset(child: AcpStructuredChild, now = Date.now): void {
  const source = child.spec.dialect.usageLimitReset
  const lane = child.lane
  if (!source || !lane) {
    return
  }
  const { failures } = lane.translator
  const provider = isNativeChatAgent(child.spec.agent) ? child.spec.agent : ('other' as const)
  const reads = new Map<string, { ready: Promise<void>; settle: () => void }>()
  const asked = new BoundedMap<string, true>({ maxEntries: 128 })
  child.resetReads = reads
  let closed = false
  const report = (open: (() => boolean) | undefined, reason?: ResetContinueNoResetReason) => {
    try {
      if (!closed) {
        const base = { provider, prompt_open: open?.() === true }
        const body = reason
          ? { ...base, result: 'no_reset' as const, reason }
          : { ...base, result: 'reset_found' as const }
        track('native_chat_reset_continue', body)
      }
    } catch {}
  }
  failures.onDispose = () => ((closed = true), [...reads.values()].forEach((e) => e.settle()))
  failures.onUnknownReset = (turn) => {
    const id = lane.turnItemId(turn)
    if (closed || asked.has(turn) || reads.has(id)) {
      return
    }
    asked.set(turn, true)
    const open = turn.startsWith(ACP_PROMPT_TURN_PREFIX)
      ? child.turns?.capturePendingSend(turn.slice(ACP_PROMPT_TURN_PREFIX.length))
      : undefined
    const { promise: ready, resolve } = Promise.withResolvers<void>()
    const settle = () => {
      clearTimeout(timer)
      if (reads.get(id) === entry) {
        reads.delete(id)
      }
      resolve()
    }
    const entry = { ready, settle }
    const timer = setTimeout(settle, RESET_READ_TIMEOUT_MS)
    timer.unref?.()
    reads.set(id, entry)
    void Promise.resolve()
      .then(() => child.connection.requestExtension(source.method, {}, RESET_READ_TIMEOUT_MS))
      .then(
        async (reply) => {
          const found = closed ? undefined : source.read(reply, now())
          if (typeof found === 'string') {
            report(open, found)
          } else if (found) {
            report(open)
            if (failures.needsReset(turn)) {
              lane.apply(failures.row(turn, { stopReason: 'rate_limit', usageLimit: found }))
              await child.events?.written?.().catch(() => undefined)
            }
          }
        },
        () => report(open, 'billing_failed')
      )
      .finally(settle)
  }
}
