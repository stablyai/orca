import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { ManualAccountSwitchBlockedReason } from '../../../../shared/agent-accounts/manual-account-switch-types'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticPaneHolderStore } from './automatic-pane-holders'
import type { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'

type RestartFn = OrcaRuntimeWithRestartAgentPaneInPlace['restartAgentPaneInPlace']
export const isAgentPaneIdlePhase = (p: AgentPhase): boolean => p === 'rest' || p === 'done'

export type SinglePaneAccountMoveDeps = {
  continuesAfterUsageLimit?: () => boolean
  beforeIdleMove?: (paneKey: string) => Promise<void>
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (pty: RuntimePtyWorktreeRecord) => string | null
  readStatusRow?: (paneKey: string, agent: TuiAgent) => AgentStatusIpcPayload | null
  readLastTypedInputAt?: (ptyId: string) => number | null
  readHeldMailNoticeAt?: (ptyId: string) => number | null
  readTypedInputRevision?: (ptyId: string) => number
  preStopTimeoutMs?: number
  restartAgentPaneInPlace: (
    ptyId: string,
    session: Parameters<RestartFn>[1],
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => ReturnType<RestartFn>
}

export type SinglePaneMoveOutcome =
  | { status: 'moved'; ptyId: string; followupAccepted?: Promise<boolean> }
  | { status: 'deferred'; reason: 'busy' | 'terminal_draft' }
  | { status: 'blocked'; reason: ManualAccountSwitchBlockedReason }
  | { status: 'skipped'; reason: 'unknown_account' | 'already_on_target' | 'superseded' }

export type DeferredPaneAccountMove = {
  provider: AutomaticSwitchProvider
  paneKey: string
  ptyId: string
  incarnationId: string | null
  sessionId: string
  targetAccount: string | null
  generation: string
  continueAfterLimit: boolean
  terminal: AutomaticSwitchTerminalAdapter
}

const mapRefusal = (r: string): ManualAccountSwitchBlockedReason =>
  r === 'viewer_cannot_follow' || r === 'saved_layout_differs' ? r : 'restart_failed'

export function hasTerminalPaneUnsentDraft(
  row: Pick<AgentStatusIpcPayload, 'state' | 'stateStartedAt' | 'turnStartedAt'> | null | undefined,
  lastTypedInputAt: number | null | undefined,
  heldMailNoticeAt?: number | null | undefined
): boolean {
  const inputAt = Math.max(lastTypedInputAt ?? -1, heldMailNoticeAt ?? -1)
  const floor =
    row?.state === 'done' && row.turnStartedAt !== undefined
      ? Math.min(row.stateStartedAt, row.turnStartedAt)
      : row?.stateStartedAt
  return (
    inputAt >= 0 &&
    (!row || ((row.state === 'working' || row.state === 'done') && inputAt >= (floor ?? 0)))
  )
}

const blockReasonOf = (
  pane: AutomaticSwitchTerminalPane,
  terminal: AutomaticSwitchTerminalAdapter,
  targetAccount: string | null,
  isShared = false
): ManualAccountSwitchBlockedReason | null =>
  !terminal.resumes
    ? (terminal.resumesBlockedReason ?? pane.cannotFollowReason ?? 'restart_failed')
    : (terminal.targetBlockReason?.(targetAccount) ??
      (pane.cannotFollow || !pane.session
        ? (pane.cannotFollowReason ?? 'unverified_conversation')
        : isShared
          ? 'shared_conversation'
          : null))

export function classifyPaneForAccountMove(
  pane: AutomaticSwitchTerminalPane,
  terminal: AutomaticSwitchTerminalAdapter,
  targetAccount: string | null,
  deps: Pick<SinglePaneAccountMoveDeps, 'phaseOf' | 'restartRefusalBeforeStop'> &
    Partial<SinglePaneAccountMoveDeps>,
  isShared: boolean,
  options?: { checkDraft?: boolean }
) {
  const account = terminal.paneAccount(pane)
  const blocked = blockReasonOf(pane, terminal, targetAccount, isShared)
  const refusal = blocked ?? deps.restartRefusalBeforeStop(pane.pty)
  return account === undefined || account === targetAccount
    ? {
        kind: 'skipped' as const,
        reason:
          account === undefined ? ('unknown_account' as const) : ('already_on_target' as const)
      }
    : refusal !== null
      ? { kind: 'blocked' as const, reason: blocked ?? mapRefusal(refusal) }
      : !isAgentPaneIdlePhase(deps.phaseOf(pane.paneKey))
        ? { kind: 'deferred' as const, reason: 'busy' as const }
        : options?.checkDraft !== false &&
            hasTerminalPaneUnsentDraft(
              deps.readStatusRow?.(pane.paneKey, pane.agent),
              deps.readLastTypedInputAt?.(pane.pty.ptyId),
              deps.readHeldMailNoticeAt?.(pane.pty.ptyId)
            )
          ? { kind: 'deferred' as const, reason: 'terminal_draft' as const }
          : { kind: 'eligible' as const }
}

export async function moveSingleAgentPane(
  deps: SinglePaneAccountMoveDeps,
  input: Pick<
    DeferredPaneAccountMove,
    'provider' | 'terminal' | 'targetAccount' | 'continueAfterLimit'
  > & {
    pane: AutomaticSwitchTerminalPane
    skipBeforeIdleMove?: boolean
    checkDraft?: boolean
    stillAllowed: () => boolean
    holders?: AutomaticPaneHolderStore
  }
): Promise<SinglePaneMoveOutcome> {
  const { provider, terminal, pane, targetAccount, continueAfterLimit, stillAllowed } = input
  const { ptyId } = pane.pty
  const { session } = pane
  if (!session) {
    return { status: 'blocked', reason: pane.cannotFollowReason ?? 'unverified_conversation' }
  }
  const initialRev = input.checkDraft !== false ? deps.readTypedInputRevision?.(ptyId) : undefined
  const timeoutMs = deps.preStopTimeoutMs ?? 10_000
  const draftClean = (id = ptyId): boolean =>
    input.checkDraft === false ||
    ((initialRev === undefined || deps.readTypedInputRevision?.(id) === initialRev) &&
      !hasTerminalPaneUnsentDraft(
        deps.readStatusRow?.(pane.paneKey, pane.agent),
        deps.readLastTypedInputAt?.(id),
        deps.readHeldMailNoticeAt?.(id)
      ))
  const canMoveNow = (id = ptyId): boolean =>
    stillAllowed() &&
    terminal.resumes &&
    isAgentPaneIdlePhase(deps.phaseOf(pane.paneKey)) &&
    draftClean(id)
  try {
    if (
      !continueAfterLimit &&
      !input.skipBeforeIdleMove &&
      deps.beforeIdleMove &&
      !(await withTimeoutResult(deps.beforeIdleMove(pane.paneKey), timeoutMs)).ok
    ) {
      return { status: 'deferred', reason: 'busy' }
    }
    const targetBlocked = blockReasonOf(pane, terminal, targetAccount)
    if (targetBlocked !== null || !canMoveNow()) {
      return targetBlocked !== null
        ? { status: 'blocked', reason: targetBlocked }
        : stillAllowed()
          ? { status: 'deferred', reason: draftClean() ? 'busy' : 'terminal_draft' }
          : { status: 'skipped', reason: 'superseded' }
    }
    const result = await deps.restartAgentPaneInPlace(
      ptyId,
      {
        agent: pane.agent,
        providerSession: session,
        alreadyAtRest: true,
        useSelectedAccount: true,
        ...(continueAfterLimit &&
          deps.continuesAfterUsageLimit?.() === true && {
            followupPrompt: NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
            ...(terminal.continueBeforePaste && {
              followupBeforePaste: (id) => terminal.continueBeforePaste!(pane, id)
            })
          })
      },
      async () =>
        canMoveNow() &&
        (!terminal.paneStillMoves ||
          withTimeout(Promise.resolve(terminal.paneStillMoves(pane)), timeoutMs, false)),
      (cur) => canMoveNow(cur.ptyId)
    )
    if (!result.ok || result.keptOldAccount) {
      return !stillAllowed()
        ? { status: 'skipped', reason: 'superseded' }
        : !result.ok && result.reason === 'busy'
          ? { status: 'deferred', reason: draftClean() ? 'busy' : 'terminal_draft' }
          : { status: 'blocked', reason: result.ok ? 'restart_failed' : mapRefusal(result.reason) }
    }
    terminal.noteRestarted?.(result.ptyId, targetAccount, { previousPtyId: ptyId, session })
    input.holders?.noteRestarted(provider, ptyId, result.ptyId, pane.paneKey, session.id)
    return {
      status: 'moved',
      ptyId: result.ptyId,
      ...(result.followupAccepted && { followupAccepted: result.followupAccepted })
    }
  } catch (error) {
    console.warn('[runtime] could not move a terminal onto the selected account', {
      provider,
      ptyId,
      error
    })
    return { status: 'blocked', reason: 'restart_failed' }
  }
}

export class DeferredPaneAccountMoveTracker {
  private readonly pending = new Map<string, DeferredPaneAccountMove>()
  private readonly inFlight = new Set<string>()
  constructor(
    private readonly deps: SinglePaneAccountMoveDeps,
    private readonly opts: {
      holders?: AutomaticPaneHolderStore
      isGenerationCurrent: (provider: AutomaticSwitchProvider, generation: string) => boolean
      onSettled?: (entry: DeferredPaneAccountMove, outcome: SinglePaneMoveOutcome) => void
    }
  ) {}
  get size(): number {
    return this.pending.size
  }
  has = (paneKey: string): boolean => this.pending.has(paneKey)
  defer = (entry: DeferredPaneAccountMove): void => void this.pending.set(entry.paneKey, entry)
  prune = (paneKey: string): void => void this.pending.delete(paneKey)
  notePtyExited = (ptyId: string): void =>
    this.pending.forEach((e, k) => e.ptyId === ptyId && this.pending.delete(k))
  supersede = (provider: AutomaticSwitchProvider, keepGen?: string): void =>
    this.pending.forEach(
      (e, k) => e.provider === provider && e.generation !== keepGen && this.pending.delete(k)
    )
  async onPaneSafeEdge(paneKey: string): Promise<SinglePaneMoveOutcome | null> {
    const entry = this.pending.get(paneKey)
    if (!entry || this.inFlight.has(paneKey)) {
      return null
    }
    const isCurrent = () =>
      this.pending.get(paneKey) === entry &&
      this.opts.isGenerationCurrent(entry.provider, entry.generation) &&
      entry.terminal.hostAccount() === entry.targetAccount
    const settle = (outcome: SinglePaneMoveOutcome) => {
      if (this.pending.get(paneKey) === entry) {
        this.pending.delete(paneKey)
      }
      return outcome.status !== 'skipped'
        ? (this.opts.onSettled?.(entry, outcome), outcome)
        : outcome
    }
    const cur = isCurrent() ? (entry.terminal.paneForKey?.(paneKey) ?? null) : null
    if (
      cur?.pty.ptyId !== entry.ptyId ||
      (cur.pty.incarnationId ?? null) !== entry.incarnationId ||
      cur.session?.id !== entry.sessionId
    ) {
      return settle({ status: 'skipped', reason: 'superseded' })
    }
    const cls = classifyPaneForAccountMove(
      cur,
      entry.terminal,
      entry.targetAccount,
      this.deps,
      false
    )
    if (cls.kind !== 'eligible') {
      return cls.kind === 'deferred'
        ? { status: 'deferred', reason: cls.reason }
        : settle(
            cls.kind === 'blocked'
              ? { status: 'blocked', reason: cls.reason }
              : { status: 'skipped', reason: cls.reason }
          )
    }
    this.inFlight.add(paneKey)
    try {
      const shared = this.opts.holders
        ? await withTimeoutResult(
            this.opts.holders.isShared(entry.provider, entry.terminal, cur, entry.targetAccount),
            this.deps.preStopTimeoutMs ?? 10_000
          )
        : { ok: true as const, value: false }
      const outcome: SinglePaneMoveOutcome = !isCurrent()
        ? { status: 'skipped', reason: 'superseded' }
        : !shared.ok
          ? { status: 'deferred', reason: 'busy' }
          : shared.value
            ? { status: 'blocked', reason: 'shared_conversation' }
            : await moveSingleAgentPane(this.deps, {
                ...entry,
                pane: cur,
                holders: this.opts.holders,
                stillAllowed: isCurrent
              })
      return outcome.status === 'deferred' ? outcome : settle(outcome)
    } finally {
      this.inFlight.delete(paneKey)
    }
  }
}
