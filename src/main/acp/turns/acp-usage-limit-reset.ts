import { isNativeChatAgent } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import type { ResetContinueNoResetReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import { track } from '../../telemetry/client'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpStructuredLane } from '../journal/acp-structured-lane'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'

const RESET_READ_TIMEOUT_MS = 5_000

/** Fills a limit row's missing reset from the agent that hit it; the turn's end never waits. */
export function readAcpUsageLimitReset(
  child: AcpStructuredChild,
  lane: AcpStructuredLane,
  { usageLimitReset: source }: AcpDialect,
  now: () => number = Date.now
): void {
  if (!source) {
    return
  }
  const { failures } = lane.translator
  const provider = isNativeChatAgent(child.spec.agent) ? child.spec.agent : 'other'
  let closed = false
  let release = () => {}
  const disposed = new Promise<void>((r) => (release = r))
  const noReset = (reason: ResetContinueNoResetReason) => {
    try {
      if (!closed) {
        const prompt_open = child.turns?.running === true
        track('native_chat_reset_continue', { provider, result: 'no_reset', reason, prompt_open })
      }
    } catch {}
  }
  failures.onDispose = () => ((closed = true), release())
  failures.onUnknownReset = (turn) => {
    const work = Promise.resolve()
      .then(() => child.connection.requestExtension(source.method, {}, RESET_READ_TIMEOUT_MS))
      .then(
        async (reply) => {
          const found = closed ? undefined : source.read(reply, now())
          if (typeof found === 'string') {
            noReset(found)
          } else if (found && failures.has(turn)) {
            lane.apply(failures.row(turn, { stopReason: 'rate_limit', usageLimit: found }))
            await child.events?.written?.().catch(() => undefined)
          }
        },
        () => noReset('billing_failed')
      )
    const entry = {
      turnItemId: lane.turnItemId(turn),
      ready: Promise.race([work, disposed]).finally(
        () => child.resetRead === entry && (child.resetRead = undefined)
      )
    }
    child.resetRead = entry
  }
}
