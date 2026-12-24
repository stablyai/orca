// Closed-enum, non-throwing telemetry for native chat usage-limit reset continuation.
// Never include names, ids, paths, prompts or error text.

import * as agents from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import type * as schema from '../../shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
import * as chain from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { UsageLimitContinueDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitAccountHolds } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'
import * as disp from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import { track } from './client'

export const RESET_CONTINUE_HELD_MS = 10 * 60_000
const MAX_SETTLED = 512

export type ResetContinueHeld = { reason: schema.ResetContinueHeldReason; detail?: string }
export type ResetContinueGate = 'sent' | 'ended' | ResetContinueHeld

export const bucketResetContinueMs = (ms: number): schema.ResetContinueBucket =>
  !Number.isFinite(ms) || ms < 60_000
    ? '<1m'
    : ms < 3 * 60_000
      ? '1-3m'
      : ms < RESET_CONTINUE_HELD_MS
        ? '3-10m'
        : '>10m'

export const readinessToResetGate = (
  r: Exclude<ReturnType<UsageLimitAccountHolds['readiness']>, 'ready'>
): ResetContinueHeld =>
  r === 'send_refused' ? { reason: 'send_refused' } : { reason: 'reading', detail: r }

const emit = (p: Parameters<typeof track<'native_chat_reset_continue'>>[1]): void => {
  try {
    track('native_chat_reset_continue', p)
  } catch {}
}

type Entry = {
  key: string
  resetsAt: number
  provider: agents.NativeChatAgent | 'other'
  bot: boolean
  held: boolean
  gate?: ResetContinueHeld
}

/** Bounded in-memory tracker emitting at most once per (chat, limit), plus one "sent" if held sends later. */
export class NativeChatResetContinueTracker {
  readonly startedAt: number
  private disposed = false
  private readonly active = new Map<string, Entry>()
  private readonly settled = new Set<string>()
  constructor(private readonly now: () => number) {
    this.startedAt = now()
  }

  beginPass = (): void => this.active.forEach((e) => (e.gate = undefined))

  observeRead(
    host: UsageLimitContinueDeps['host'],
    id: string,
    read: chain.HostUsageLimitCut | null
  ): void {
    if (this.disposed) {
      return
    }
    const at = read?.resetsAt
    if (!read || read.signedOut || read.switchOnly || at === undefined || !Number.isFinite(at)) {
      return this.report(id, 'ended')
    }
    const rec = host.store.getRecord(id)
    if (!rec || rec.location.executionHostId !== host.store.hostId) {
      return void this.active.delete(id)
    }
    const key = `${id}\0${chain.usageLimitContinueIdentity(read)}`
    if (this.active.get(id)?.key !== key) {
      this.report(id, 'ended')
    }
    if (
      !this.active.has(id) &&
      !this.settled.has(key) &&
      at >= this.startedAt &&
      disp.usageLimitCutContinuable(host, id, { ...read, chain: 0 })
    ) {
      this.active.set(id, {
        key,
        resetsAt: at,
        provider: agents.isNativeChatAgent(rec.provider) ? rec.provider : 'other',
        bot: host.isBotHome?.(rec.location.workspaceId) === true || isBotGroupMemberSession(id),
        held: false
      })
    }
  }

  noteBlocked(
    deps: UsageLimitContinueDeps,
    holds: UsageLimitAccountHolds,
    id: string,
    cut: chain.HostUsageLimitCut | null,
    attempt?: disp.UsageLimitContinueAttempt
  ): void {
    if (!cut || !this.active.has(id)) {
      return
    }
    const ok = disp.usageLimitCutContinuable(deps.host, id, cut)
    this.report(
      id,
      !ok
        ? cut.chain >= chain.USAGE_LIMIT_CONTINUE_CHAIN_LIMIT &&
          disp.usageLimitCutContinuable(deps.host, id, { ...cut, chain: 0 })
          ? { reason: 'chain_limit' }
          : 'ended'
        : attempt?.unconfirmed || (attempt?.count ?? 0) >= 5
          ? { reason: 'send_refused' }
          : disp.waitingForManualContinue(deps, holds, id, cut)
            ? { reason: 'switch_pending' }
            : { reason: 'not_eligible' }
    )
  }

  report(id: string, gate: ResetContinueGate): void {
    const e = this.disposed ? undefined : this.active.get(id)
    if (!e || typeof gate === 'object') {
      if (e && !e.held && typeof gate === 'object') {
        e.gate = gate
      }
      return
    }
    this.active.delete(id)
    const now = this.now()
    if (now < e.resetsAt) {
      return
    }
    if (this.settled.size >= MAX_SETTLED) {
      this.settled.delete(this.settled.values().next().value!)
    }
    this.settled.add(e.key)
    const { provider, bot } = e
    if (gate === 'sent') {
      emit({ provider, bot, result: 'sent', bucket: bucketResetContinueMs(now - e.resetsAt) })
    } else if (!e.held) {
      emit({ provider, bot, result: 'ended' })
    }
  }

  finishPass(): void {
    const now = this.now()
    this.active.forEach((e) => {
      if (this.disposed || !e.gate || e.held || now < e.resetsAt + RESET_CONTINUE_HELD_MS) {
        return
      }
      e.held = true
      const p = { provider: e.provider, bot: e.bot, reason: e.gate.reason }
      emit({ ...p, result: 'held' })
      console.debug(
        '[usage-limit-continue] reset continue held',
        e.gate.detail ? { ...p, detail: e.gate.detail } : p
      )
    })
  }

  retain = (shown: ReadonlySet<string>): void =>
    this.active.forEach((_e, id) => !shown.has(id) && this.report(id, 'ended'))

  clear = (): void => {
    this.disposed = true
    this.active.clear()
    this.settled.clear()
  }
}
