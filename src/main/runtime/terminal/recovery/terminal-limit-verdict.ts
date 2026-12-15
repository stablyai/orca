import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import * as fail from '../../../../shared/agent-session/failures/agent-session-failure'
import * as host from '../../../../shared/execution-host/execution-host'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import type * as sw from '../../../providers/accounts/automatic-switch-adapter'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import * as track from './terminal-outcome-tracking'
import type * as detect from './terminal-usage-limit-detect'
import type { TerminalLimitHandleArgs } from './terminal-usage-limit-join'

export type ReadPty = (k: string) => { ptyId: string; incarnationId?: string | null } | null
export type TerminalLimitVerdictKey = {
  executionHostId?: host.ExecutionHostId | null
  worktreeId?: string | null
  paneKey: string
  ptyId?: string | null
  incarnationId?: string | null
  stateStartedAt?: number | null
  turnEndedAt?: number | null
}
export type TerminalLimitVerdict = {
  disposition: 'suppressed' | 'deliver'
  failure?: fail.AgentSessionFailureFact
  reasonText?: string
  ptyReplaced?: true
}
export type TerminalLimitVerdictHandle = {
  awaitVerdict: (signal?: AbortSignal) => Promise<TerminalLimitVerdict>
  claimAlertDelivery: () => boolean
}
const SUPPRESSED: TerminalLimitVerdict = { disposition: 'suppressed' }
const REPLACED = new Set(['moved', 'create_failed', 'kept_old_account', 'stop_failed'])
const translate = (key: string, fallback: string) =>
  getRuntimeDesktopSurface().translateNotification?.(key, fallback) ?? fallback
const unconfirmed = () =>
  translate(
    'accounts.automaticSwitchReason.continuationUnconfirmed',
    "Switched accounts, but couldn't confirm the session continued. Open it to check."
  )
const limitFailure = (row: Pick<AgentStatusIpcPayload, 'mainAgent'>, resetsAt?: number) =>
  fail.agentSessionFailureFact('usageLimitReached', {
    ...(resetsAt !== undefined && { usageLimit: { resetsAt } }),
    detail: fail.providerDiagnostic(row.mainAgent?.failure?.message ?? '', 'person')
  })
export const awaitWithinDeadline = <T>(p: Promise<T>, deadline: number, now: () => number) =>
  deadline <= now()
    ? Promise.resolve({ ok: false as const })
    : withTimeoutResult(p, deadline - now())
export const noteMoveOutcome = (
  e: track.TerminalOutcomeEntry | undefined,
  kind: string,
  arg?: string
) => {
  if (!e) {
    return
  }
  if (kind === 'timeout' || kind === 'waiting') {
    e.reasonText ??=
      kind === 'timeout'
        ? unconfirmed()
        : automaticAccountSwitchReasonText('all-cooling-down', arg ?? '')
  } else if (REPLACED.has(kind)) {
    e.ptyReplaced = true
    e.replacementPtyId = arg ?? e.replacementPtyId
  }
}
export const buildOutcomeMeta = (
  c: { paneKey: string; workspace?: { worktreeId?: string } | null },
  row: AgentStatusIpcPayload,
  limit: sw.AutomaticSwitchTerminalLimit | null,
  deps: { readHookRow: (k: string) => AgentStatusIpcPayload | null; readPtyIdentity?: ReadPty },
  pty = deps.readPtyIdentity?.(c.paneKey)
) => ({
  worktreeId: c.workspace?.worktreeId || row.worktreeId || undefined,
  originalPtyId: pty?.ptyId,
  incarnationId: pty?.incarnationId,
  failure: limit ? limitFailure(row, limit.resetsAt) : undefined,
  readHookRow: deps.readHookRow
})
export const applyReasonMeta = (
  a: Pick<TerminalLimitHandleArgs, 'entry' | 'row' | 'limit' | 'adapter' | 'onward'> & {
    deps: Pick<detect.TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  },
  o: detect.TerminalLimitSwitchOutcome
) => {
  const { entry, row, limit, adapter, onward, deps } = a
  if (!entry) {
    return
  }
  if (o.outcome === 'unmoved') {
    entry.reasonText ??= o.reasonText
  }
  const reset =
    onward || limit.resetsAt !== undefined
      ? null
      : track.earliestReliableTerminalResetAt(
          limit,
          deps.readCooldowns(adapter.provider),
          deps.now()
        )
  if (reset !== null) {
    entry.failure = limitFailure(row, reset)
  }
}
export const awaitSwitch = (
  map: Map<string, track.TerminalOutcomeEntry>,
  pk: string,
  at: number
) => {
  const e = map.get(pk)
  return e && (e.stateStartedAt === at || e.turnEndedAt === at)
    ? e.promise.then((o) =>
        o.outcome === 'moved' && o.continued
          ? o
          : e.superseded
            ? { outcome: 'superseded' as const }
            : o
      )
    : null
}
const samePty = (
  e: track.TerminalOutcomeEntry,
  pty?: { ptyId?: string | null; incarnationId?: string | null } | null
) =>
  !pty ||
  (e.ptyReplaced && pty.ptyId
    ? pty.ptyId === e.originalPtyId ||
      (e.replacementPtyId !== undefined && pty.ptyId === e.replacementPtyId)
    : (!e.originalPtyId || !pty.ptyId || pty.ptyId === e.originalPtyId) &&
      (!e.incarnationId || !pty.incarnationId || pty.incarnationId === e.incarnationId))
export function lookupVerdict(
  map: Map<string, track.TerminalOutcomeEntry>,
  rawKey: TerminalLimitVerdictKey,
  d: Pick<detect.TerminalUsageLimitDeps, 'readHookRow'> & { readPtyIdentity?: ReadPty },
  isDisposed: () => boolean,
  usePanePty = false
): TerminalLimitVerdictHandle | null {
  const pk = rawKey.paneKey
  const e =
    !isDisposed() &&
    (!rawKey.executionHostId || rawKey.executionHostId === host.LOCAL_EXECUTION_HOST_ID)
      ? map.get(pk)
      : undefined
  if (!e) {
    return null
  }
  const k = usePanePty ? { ...rawKey, ...d.readPtyIdentity?.(pk) } : rawKey
  const stamp = [k.stateStartedAt, k.turnEndedAt].some(
    (ts) => ts != null && (e.stateStartedAt === ts || e.turnEndedAt === ts)
  )
  const sameWt =
    !e.worktreeId ||
    !k.worktreeId ||
    physicalWorkspaceOf(e.worktreeId) === physicalWorkspaceOf(k.worktreeId)
  if (!stamp || !sameWt || !samePty(e, k)) {
    return null
  }
  const build = (o: detect.TerminalLimitSwitchOutcome): TerminalLimitVerdict => {
    const row = d.readHookRow(pk)
    return (o.outcome === 'moved' && o.continued) ||
      o.outcome === 'superseded' ||
      e.superseded ||
      isDisposed() ||
      row?.state === 'working' ||
      (row?.turnStartedAt ?? 0) > e.stateStartedAt ||
      !samePty(e, d.readPtyIdentity?.(pk))
      ? SUPPRESSED
      : {
          disposition: 'deliver',
          failure: e.failure,
          reasonText: (o.outcome === 'unmoved' ? o.reasonText : undefined) ?? e.reasonText,
          ptyReplaced: e.ptyReplaced
        }
  }
  return {
    claimAlertDelivery: () => (e.alertDelivered ? false : ((e.alertDelivered = true), true)),
    awaitVerdict: (signal) =>
      e.settled
        ? Promise.resolve(build(e.settled))
        : isDisposed() || e.superseded || signal?.aborted
          ? Promise.resolve(SUPPRESSED)
          : new Promise((resolve) => {
              const done = (v: TerminalLimitVerdict) => {
                e.waiters?.delete(cancel)
                signal?.removeEventListener('abort', cancel)
                resolve(v)
              }
              const cancel = () => done(SUPPRESSED)
              ;(e.waiters ??= new Set()).add(cancel)
              signal?.addEventListener('abort', cancel, { once: true })
              void e.promise.then((o) => done(build(o)))
            })
  }
}
