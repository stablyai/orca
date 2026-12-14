import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import type { ManualAccountSwitchBlockedReason } from '../../../../shared/agent-accounts/manual-account-switch-types'
import {
  withTimeout,
  withTimeoutResult
} from '../../../../shared/concurrency/promise-timeout-fallback'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticPaneHolderStore } from './automatic-pane-holders'
import type { AgentPaneRestartResult } from './restart-agent-pane-in-place'

export const SINGLE_PANE_PRE_STOP_TIMEOUT_MS = 10_000

export function isAgentPaneIdlePhase(phase: AgentPhase): boolean {
  return phase === 'rest' || phase === 'done'
}

export type SinglePaneAccountMoveDeps = {
  continuesAfterUsageLimit?: () => boolean
  beforeIdleMove?: (paneKey: string) => Promise<void>
  phaseOf: (paneKey: string) => AgentPhase
  restartRefusalBeforeStop: (
    pty: RuntimePtyWorktreeRecord
  ) => 'viewer_cannot_follow' | 'saved_layout_differs' | string | null
  readStatusRow?: (paneKey: string, agent: TuiAgent) => AgentStatusIpcPayload | null
  readLastTypedInputAt?: (ptyId: string) => number | null
  readHeldMailNoticeAt?: (ptyId: string) => number | null
  readTypedInputRevision?: (ptyId: string) => number
  preStopTimeoutMs?: number
  restartAgentPaneInPlace: (
    ptyId: string,
    session: {
      agent: TuiAgent
      providerSession: AgentProviderSessionMetadata | null
      followupPrompt?: string
      followupBeforePaste?: (ptyId: string) => Promise<string | undefined>
      alreadyAtRest?: boolean
      useSelectedAccount?: true
    },
    stillCurrent: () => boolean | Promise<boolean>,
    beforeStop: (current: RuntimePtyWorktreeRecord) => boolean
  ) => Promise<AgentPaneRestartResult>
}

export type SinglePaneMoveClassification =
  | { kind: 'eligible' }
  | { kind: 'deferred'; reason: 'busy' | 'terminal_draft' }
  | { kind: 'blocked'; reason: ManualAccountSwitchBlockedReason }
  | { kind: 'skipped'; reason: 'unknown_account' | 'already_on_target' }

export type SinglePaneMoveOutcome =
  | { status: 'moved'; ptyId: string; followupAccepted?: Promise<boolean> }
  | { status: 'deferred'; reason: 'busy' | 'terminal_draft' }
  | { status: 'blocked'; reason: ManualAccountSwitchBlockedReason }
  | { status: 'skipped'; reason: 'unknown_account' | 'already_on_target' | 'superseded' }

/** Matches hibernation input safety on the host: typed input or a held mail notice during working or
 *  the open done tail may hold unsent text, so the terminal waits for send or clear before moving. */
export function hasTerminalPaneUnsentDraft(
  row: Pick<AgentStatusIpcPayload, 'state' | 'stateStartedAt' | 'turnStartedAt'> | null | undefined,
  lastTypedInputAt: number | null | undefined,
  heldMailNoticeAt?: number | null | undefined
): boolean {
  const inputAt =
    lastTypedInputAt != null && heldMailNoticeAt != null
      ? Math.max(lastTypedInputAt, heldMailNoticeAt)
      : (lastTypedInputAt ?? heldMailNoticeAt ?? null)
  if (inputAt === null) {
    return false
  }
  if (!row) {
    return true
  }
  if (row.state === 'working') {
    return inputAt >= row.stateStartedAt
  }
  if (row.state === 'done') {
    const floor =
      row.turnStartedAt !== undefined
        ? Math.min(row.stateStartedAt, row.turnStartedAt)
        : row.stateStartedAt
    return inputAt >= floor
  }
  return false
}

function mapRefusalReason(refusal: string): ManualAccountSwitchBlockedReason {
  if (refusal === 'viewer_cannot_follow' || refusal === 'saved_layout_differs') {
    return refusal
  }
  return 'restart_failed'
}

export function classifyPaneForAccountMove(
  pane: AutomaticSwitchTerminalPane,
  terminal: AutomaticSwitchTerminalAdapter,
  targetAccount: string | null,
  deps: Pick<
    SinglePaneAccountMoveDeps,
    | 'phaseOf'
    | 'restartRefusalBeforeStop'
    | 'readStatusRow'
    | 'readLastTypedInputAt'
    | 'readHeldMailNoticeAt'
  >,
  isShared: boolean,
  options?: { checkDraft?: boolean }
): SinglePaneMoveClassification {
  const account = terminal.paneAccount(pane)
  if (account === undefined) {
    return { kind: 'skipped', reason: 'unknown_account' }
  }
  if (account === targetAccount) {
    return { kind: 'skipped', reason: 'already_on_target' }
  }
  if (!terminal.resumes) {
    return {
      kind: 'blocked',
      reason: terminal.resumesBlockedReason ?? pane.cannotFollowReason ?? 'restart_failed'
    }
  }
  const targetBlocked = terminal.targetBlockReason?.(targetAccount) ?? null
  if (targetBlocked !== null) {
    return { kind: 'blocked', reason: targetBlocked }
  }
  if (pane.cannotFollow || !pane.session) {
    return { kind: 'blocked', reason: pane.cannotFollowReason ?? 'unverified_conversation' }
  }
  if (isShared) {
    return { kind: 'blocked', reason: 'shared_conversation' }
  }
  const refusal = deps.restartRefusalBeforeStop(pane.pty)
  if (refusal !== null) {
    return { kind: 'blocked', reason: mapRefusalReason(refusal) }
  }
  if (!isAgentPaneIdlePhase(deps.phaseOf(pane.paneKey))) {
    return { kind: 'deferred', reason: 'busy' }
  }
  if (options?.checkDraft !== false) {
    const row = deps.readStatusRow?.(pane.paneKey, pane.agent) ?? null
    const hasDraft = hasTerminalPaneUnsentDraft(
      row,
      deps.readLastTypedInputAt?.(pane.pty.ptyId),
      deps.readHeldMailNoticeAt?.(pane.pty.ptyId)
    )
    if (hasDraft) {
      return { kind: 'deferred', reason: 'terminal_draft' }
    }
  }
  return { kind: 'eligible' }
}

/** Moves one verified-idle pane onto `targetAccount` below automatic policy, with bounded pre-stop
 *  checks and a synchronous `beforeStop` recheck of currency, idle phase, and typed input revision. */
export async function moveSingleAgentPane(
  deps: SinglePaneAccountMoveDeps,
  input: {
    provider: AutomaticSwitchProvider
    terminal: AutomaticSwitchTerminalAdapter
    pane: AutomaticSwitchTerminalPane
    targetAccount: string | null
    continueAfterLimit: boolean
    skipBeforeIdleMove?: boolean
    checkDraft?: boolean
    stillAllowed: () => boolean
    holders?: AutomaticPaneHolderStore
  }
): Promise<SinglePaneMoveOutcome> {
  const { provider, terminal, pane, targetAccount, continueAfterLimit, stillAllowed } = input
  if (!pane.session) {
    return { status: 'blocked', reason: pane.cannotFollowReason ?? 'unverified_conversation' }
  }
  const checkDraft = input.checkDraft !== false
  const initialInputRev = checkDraft ? deps.readTypedInputRevision?.(pane.pty.ptyId) : undefined
  const timeoutMs = deps.preStopTimeoutMs ?? SINGLE_PANE_PRE_STOP_TIMEOUT_MS

  const draftStillClean = (ptyId: string): boolean => {
    if (!checkDraft) {
      return true
    }
    if (initialInputRev !== undefined && deps.readTypedInputRevision?.(ptyId) !== initialInputRev) {
      return false
    }
    const row = deps.readStatusRow?.(pane.paneKey, pane.agent) ?? null
    return !hasTerminalPaneUnsentDraft(
      row,
      deps.readLastTypedInputAt?.(ptyId),
      deps.readHeldMailNoticeAt?.(ptyId)
    )
  }

  const canMoveNow = (ptyId = pane.pty.ptyId): boolean =>
    stillAllowed() &&
    terminal.resumes &&
    isAgentPaneIdlePhase(deps.phaseOf(pane.paneKey)) &&
    draftStillClean(ptyId)

  try {
    const followupPrompt =
      continueAfterLimit && deps.continuesAfterUsageLimit?.() === true
        ? NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
        : undefined
    if (!continueAfterLimit && !input.skipBeforeIdleMove && deps.beforeIdleMove) {
      const settled = await withTimeoutResult(deps.beforeIdleMove(pane.paneKey), timeoutMs)
      if (!settled.ok) {
        return { status: 'deferred', reason: 'busy' }
      }
    }
    if (!terminal.resumes) {
      return {
        status: 'blocked',
        reason: terminal.resumesBlockedReason ?? pane.cannotFollowReason ?? 'restart_failed'
      }
    }
    const targetBlocked = terminal.targetBlockReason?.(targetAccount) ?? null
    if (targetBlocked !== null) {
      return { status: 'blocked', reason: targetBlocked }
    }
    if (!canMoveNow()) {
      return stillAllowed()
        ? {
            status: 'deferred',
            reason: draftStillClean(pane.pty.ptyId) ? 'busy' : 'terminal_draft'
          }
        : { status: 'skipped', reason: 'superseded' }
    }
    const result = await deps.restartAgentPaneInPlace(
      pane.pty.ptyId,
      {
        agent: pane.agent,
        providerSession: pane.session,
        alreadyAtRest: true,
        useSelectedAccount: true,
        ...(followupPrompt && {
          followupPrompt,
          ...(terminal.continueBeforePaste && {
            followupBeforePaste: (ptyId) => terminal.continueBeforePaste!(pane, ptyId)
          })
        })
      },
      async () => {
        if (!canMoveNow()) {
          return false
        }
        if (!terminal.paneStillMoves) {
          return true
        }
        return withTimeout(Promise.resolve(terminal.paneStillMoves(pane)), timeoutMs, false)
      },
      (current) => canMoveNow(current.ptyId)
    )
    if (!result.ok || result.keptOldAccount) {
      if (!stillAllowed()) {
        return { status: 'skipped', reason: 'superseded' }
      }
      if (!result.ok && result.reason === 'busy') {
        return {
          status: 'deferred',
          reason: draftStillClean(pane.pty.ptyId) ? 'busy' : 'terminal_draft'
        }
      }
      return {
        status: 'blocked',
        reason: result.ok ? 'restart_failed' : mapRefusalReason(result.reason)
      }
    }
    // Record targetAccount even if another switch landed mid-spawn so a later pass can reconcile it.
    terminal.noteRestarted?.(result.ptyId, targetAccount, {
      previousPtyId: pane.pty.ptyId,
      session: pane.session
    })
    input.holders?.noteRestarted(
      provider,
      pane.pty.ptyId,
      result.ptyId,
      pane.paneKey,
      pane.session.id
    )
    return {
      status: 'moved',
      ptyId: result.ptyId,
      ...(result.followupAccepted ? { followupAccepted: result.followupAccepted } : {})
    }
  } catch (error) {
    console.warn('[runtime] could not move a terminal onto the selected account', {
      provider,
      ptyId: pane.pty.ptyId,
      error
    })
    return { status: 'blocked', reason: 'restart_failed' }
  }
}
