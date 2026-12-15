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
const UNCONFIRMED =
  "Switched accounts, but couldn't confirm the session continued. Open it to check."
const REPLACED = new Set(['moved', 'create_failed', 'kept_old_account', 'stop_failed'])
const unconfirmed = () =>
  getRuntimeDesktopSurface().translateNotification?.(
    'accounts.automaticSwitchReason.continuationUnconfirmed',
    UNCONFIRMED
  ) ?? UNCONFIRMED
export const limitFailure = (row: Pick<AgentStatusIpcPayload, 'mainAgent'>, resetsAt?: number) =>
  fail.agentSessionFailureFact('usageLimitReached', {
    ...(resetsAt !== undefined ? { usageLimit: { resetsAt } } : {}),
    detail: fail.providerDiagnostic(row.mainAgent?.failure?.message ?? '', 'person')
  })

export const awaitWithinDeadline = <T>(p: Promise<T>, deadline: number, now: () => number) =>
  deadline <= now()
    ? Promise.resolve({ ok: false as const })
    : withTimeoutResult(p, deadline - now()).then((r) =>
        r.ok ? { ok: true as const, value: r.value } : { ok: false as const }
      )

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
  deps: { readHookRow: (k: string) => AgentStatusIpcPayload | null; readPtyIdentity?: ReadPty }
) => ({
  worktreeId: c.workspace?.worktreeId || row.worktreeId || undefined,
  ptyId: deps.readPtyIdentity?.(c.paneKey)?.ptyId,
  incarnationId: deps.readPtyIdentity?.(c.paneKey)?.incarnationId,
  failure: limit ? limitFailure(row, limit.resetsAt) : undefined,
  readHookRow: deps.readHookRow
})

export const applyReasonMeta = (
  a: {
    entry?: track.TerminalOutcomeEntry
    row: AgentStatusIpcPayload
    limit: sw.AutomaticSwitchTerminalLimit
    adapter: sw.AutomaticSwitchAdapter
    deps: Pick<detect.TerminalUsageLimitDeps, 'readCooldowns' | 'now'>
  },
  o: detect.TerminalLimitSwitchOutcome
) => {
  if (!a.entry) {
    return
  }
  if (o.outcome === 'unmoved') {
    a.entry.reasonText ??= o.reasonText
  }
  const reset = track.earliestReliableTerminalResetAt(
    a.limit,
    a.deps.readCooldowns(a.adapter.provider),
    a.deps.now()
  )
  if (reset !== null && a.limit.resetsAt === undefined) {
    a.entry.failure = limitFailure(a.row, reset)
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

export function lookupVerdict(
  map: Map<string, track.TerminalOutcomeEntry>,
  rawKey: TerminalLimitVerdictKey,
  d: Pick<detect.TerminalUsageLimitDeps, 'readHookRow'> & { readPtyIdentity?: ReadPty },
  isDisposed: () => boolean,
  usePanePty = false
): TerminalLimitVerdictHandle | null {
  if (
    isDisposed() ||
    (rawKey.executionHostId && rawKey.executionHostId !== host.LOCAL_EXECUTION_HOST_ID)
  ) {
    return null
  }
  const p = usePanePty ? d.readPtyIdentity?.(rawKey.paneKey) : null
  const k = p ? { ...rawKey, ptyId: p.ptyId, incarnationId: p.incarnationId } : rawKey
  const e = map.get(k.paneKey)
  const [s, t] = [k.stateStartedAt, k.turnEndedAt]
  const stamp =
    e &&
    ((s != null && (e.stateStartedAt === s || e.turnEndedAt === s)) ||
      (t != null && (e.turnEndedAt === t || e.stateStartedAt === t)))
  const wtOk =
    !e?.worktreeId ||
    !k.worktreeId ||
    physicalWorkspaceOf(e.worktreeId) === physicalWorkspaceOf(k.worktreeId)
  if (
    !e ||
    !stamp ||
    !wtOk ||
    (e.ptyId && k.ptyId && e.ptyId !== k.ptyId) ||
    (e.incarnationId && k.incarnationId && e.incarnationId !== k.incarnationId)
  ) {
    return null
  }
  const build = (o: detect.TerminalLimitSwitchOutcome): TerminalLimitVerdict => {
    const pk = e.paneKey ?? ''
    const row = d.readHookRow(pk)
    const pty = d.readPtyIdentity?.(pk)
    const samePty =
      !pty ||
      (e.ptyReplaced
        ? pty.ptyId === e.ptyId || pty.ptyId === e.replacementPtyId
        : (!e.ptyId || pty.ptyId === e.ptyId) &&
          (!e.incarnationId || !pty.incarnationId || pty.incarnationId === e.incarnationId))
    if (
      (o.outcome === 'moved' && o.continued) ||
      o.outcome === 'superseded' ||
      e.superseded ||
      isDisposed() ||
      row?.state === 'working' ||
      (row?.turnStartedAt ?? 0) > e.stateStartedAt ||
      !samePty
    ) {
      return SUPPRESSED
    }
    return {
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
              const cancel = () => (e.waiters?.delete(cancel), resolve(SUPPRESSED))
              ;(e.waiters ??= new Set()).add(cancel)
              signal?.addEventListener('abort', cancel, { once: true })
              void e.promise.then(
                (o) => (
                  e.waiters?.delete(cancel),
                  signal?.removeEventListener('abort', cancel),
                  resolve(build(o))
                )
              )
            })
  }
}
