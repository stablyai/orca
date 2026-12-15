// The question an account switch asks about terminals still running an agent on the account it
// left, shared by every agent whose terminals restart onto the selected account.

import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { agentTurnEndedUncleanly } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { RuntimeTerminalAttention } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { collectHostPtyEvidence } from '../agent-session/hibernation/agent-hibernation-host-evidence'
import { lastInputBlocksHibernation } from '../agent-session/hibernation/agent-hibernation-input-guard'
import {
  hasUnsettledOrUnknownDispatch,
  latestFinite,
  toRuntimePtyId
} from '../agent-session/hibernation/agent-hibernation-pane-eligibility'
import type { AccountSwitchCopy } from './account-switch-copy'
import { announceAccountRestart, announceHeldAccountSessions } from './account-switch-toasts'

export type AccountSwitchSessionCandidate = {
  ptyId: string
  worktreeId: string
  tabId: string
  leafId: string
}

export type AccountSwitchPromptSessions = {
  /** On the account being left; `reason` says what its restart does differently. */
  onAccount: (AccountSwitchSessionCandidate & { reason?: string })[]
  /** On another account, which a restart could also move. */
  elsewhere: (AccountSwitchSessionCandidate & { accountLabel: string })[]
  cantMove: (AccountSwitchSessionCandidate & { reason: string })[]
}

export type AccountSwitchPrompt = {
  id: number
  sessions: AccountSwitchPromptSessions
  /** Opened from the restart toast: the outgoing account's sessions are already restarting. */
  review?: true
  previousAccountLabel: string
  nextAccountLabel: string
}

export type AccountSwitchPromptAnswer = (
  answer: 'restart' | 'keep',
  options?: {
    /** The sessions the user ticked; every listed session when absent. */
    ptyIds?: readonly string[]
  }
) => void

/** One open question at a time, which a dialog subscribes to. */
export function createAccountSwitchPromptStore<P extends AccountSwitchPrompt>() {
  let prompt: P | null = null
  const listeners = new Set<() => void>()
  return {
    get: (): P | null => prompt,
    set: (next: P | null): void => {
      prompt = next
      for (const listener of listeners) {
        listener()
      }
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

/** Why now: a reattach can rebind a pane while the dialog is open, and a closed pane has none. */
export function currentPtyIds(sessions: readonly AccountSwitchSessionCandidate[]): string[] {
  const layouts = useAppStore.getState().terminalLayoutsByTabId
  return sessions.flatMap((session) => {
    const ptyId = layouts[session.tabId]?.ptyIdsByLeafId?.[session.leafId]
    return ptyId ? [ptyId] : []
  })
}

/** The listed sessions an answer restarts: the ticked ones, or all of them when none were named. */
export function pickedSwitchSessions(
  sessions: AccountSwitchPromptSessions,
  chosen: readonly string[] | undefined
): AccountSwitchSessionCandidate[] {
  // Why filtered: only sessions this question listed may restart.
  const listed = [...sessions.onAccount, ...sessions.elsewhere]
  return chosen ? listed.filter((session) => chosen.includes(session.ptyId)) : listed
}

/** Answers an open dialog: restarts the ticked sessions and says so. */
export function answerAccountSwitchPrompt(args: {
  request: AccountSwitchPrompt
  answer: 'restart' | 'keep'
  options: Parameters<AccountSwitchPromptAnswer>[1]
  copy: AccountSwitchCopy
  queueRestarts: (ptyIds: string[]) => void
}): void {
  const { request, options = {} } = args
  if (args.answer === 'restart') {
    const picked = pickedSwitchSessions(request.sessions, options.ptyIds)
    // Why live: a pane closed while the dialog was open restarts nothing.
    const live = picked.filter((session) => currentPtyIds([session]).length > 0)
    const ptyIds = currentPtyIds(live)
    if (ptyIds.length > 0) {
      args.queueRestarts(ptyIds)
      const { onAccount, elsewhere, cantMove } = request.sessions
      announceAccountRestart(
        args.copy,
        ptyIds.length,
        request.nextAccountLabel,
        onAccount.length + elsewhere.length + cantMove.length - picked.length,
        undefined,
        onAccount.filter((session) => session.reason && live.includes(session)).length
      )
    }
  }
}

type SwitchHostAttention = {
  attentionByWorktreeId: Record<string, Record<string, RuntimeTerminalAttention>>
  runtimeLivenessRequiredWorktreeIds: readonly string[]
}

export type LocalPaneIdleState = 'idle' | 'busy' | 'uncertain'

/** Classifies a pane from renderer-local status and draft input only (without host attention). */
export function classifyPaneLocalIdleState(
  state: Pick<AppState, 'agentStatusByPaneKey' | 'lastTerminalInputAtByPaneKey'>,
  agent: AccountSwitchCopy['agent'] | 'codex',
  paneKey: string
): LocalPaneIdleState {
  const entry = state.agentStatusByPaneKey.get(paneKey)
  if (!entry || entry.agentType !== agent) {
    return 'uncertain'
  }
  const localLastInputAt = state.lastTerminalInputAtByPaneKey[paneKey]
  const hasLocalDraft =
    localLastInputAt !== undefined && lastInputBlocksHibernation(entry, localLastInputAt)
  if (
    entry.state !== 'done' ||
    agentTurnEndedUncleanly(entry) ||
    Boolean(entry.subagents?.length) ||
    hasUnsettledOrUnknownDispatch(entry) ||
    hasLocalDraft
  ) {
    return 'busy'
  }
  return 'idle'
}

/** True when observed host attention shows remote viewing or an unsent draft after the agent finished. */
export function isHostAttentionBusyForIdlePane(
  state: Pick<AppState, 'agentStatusByPaneKey' | 'lastTerminalInputAtByPaneKey'>,
  paneKey: string,
  attention: RuntimeTerminalAttention
): boolean {
  if (attention.shownRemotely === true) {
    return true
  }
  const entry = state.agentStatusByPaneKey.get(paneKey)
  if (!entry) {
    return false
  }
  const lastInputAt = latestFinite(
    state.lastTerminalInputAtByPaneKey[paneKey],
    attention.lastInputAt ?? undefined
  )
  return lastInputAt !== null && lastInputBlocksHibernation(entry, lastInputAt)
}

/** Splits outgoing sessions into safe (verified idle & resumable) vs. held (busy, unmonitored, draft, or new chat). */
export function partitionSafeSwitchSessions<
  T extends AccountSwitchSessionCandidate & { reason?: string }
>(
  agent: AccountSwitchCopy['agent'],
  sessions: readonly T[],
  hostAttention?: SwitchHostAttention,
  holdAll = false
): { safe: T[]; held: T[]; busyCount: number; freshCount: number } {
  const store = useAppStore.getState()
  const safe: T[] = []
  const held: T[] = []
  let busyCount = 0
  let freshCount = 0
  for (const session of sessions) {
    const fresh = Boolean(session.reason)
    const paneKey = makePaneKey(session.tabId, session.leafId)
    const worktreeAttention = hostAttention?.attentionByWorktreeId[session.worktreeId]
    const attention = worktreeAttention?.[toRuntimePtyId(session.ptyId)]
    const missingRemoteAttention = Boolean(
      hostAttention?.runtimeLivenessRequiredWorktreeIds.includes(session.worktreeId) &&
      attention === undefined
    )
    // Match hibernation safety: only auto-restart panes with confirmed clean idle state and no unsent draft.
    const verifiedIdle =
      !holdAll &&
      classifyPaneLocalIdleState(store, agent, paneKey) === 'idle' &&
      !missingRemoteAttention &&
      !(attention !== undefined && isHostAttentionBusyForIdlePane(store, paneKey, attention))
    const busy = !verifiedIdle
    if (busy || fresh) {
      held.push(session)
      if (busy && !fresh) {
        busyCount += 1
      }
      if (fresh) {
        freshCount += 1
      }
    } else {
      safe.push(session)
    }
  }
  return { safe, held, busyCount, freshCount }
}

function commitSmartSwitchSessions<T extends AccountSwitchSessionCandidate & { reason?: string }>(
  args: {
    copy: AccountSwitchCopy
    nextAccountLabel: string
    extraRestarting?: number
    otherNotMoved: number
    review?: () => void
    toastId: string
    isCurrent: () => boolean
    queueRestarts: (ptyIds: string[]) => void
  },
  sessions: readonly T[],
  hostAttention?: SwitchHostAttention,
  holdAll = false
): void {
  const { safe, held, busyCount, freshCount } = partitionSafeSwitchSessions(
    args.copy.agent,
    sessions,
    hostAttention,
    holdAll
  )
  if (safe.length > 0) {
    args.queueRestarts(safe.map((session) => session.ptyId))
  }
  const restartedCount = safe.length + (args.extraRestarting ?? 0)
  if (held.length === 0) {
    if (restartedCount > 0) {
      announceAccountRestart(
        args.copy,
        restartedCount,
        args.nextAccountLabel,
        args.otherNotMoved,
        args.review,
        0
      )
    }
    return
  }
  announceHeldAccountSessions({
    copy: args.copy,
    nextAccountLabel: args.nextAccountLabel,
    restartedCount,
    heldCount: held.length,
    busyCount,
    freshCount,
    otherNotMoved: args.otherNotMoved,
    review: args.review,
    toastId: args.toastId,
    onRestartNow: () => {
      if (!args.isCurrent()) {
        return
      }
      const layouts = useAppStore.getState().terminalLayoutsByTabId
      const surviving = held.flatMap((session) => {
        const ptyId = layouts[session.tabId]?.ptyIdsByLeafId?.[session.leafId]
        return ptyId ? [{ ptyId, fresh: Boolean(session.reason) }] : []
      })
      if (surviving.length === 0) {
        return
      }
      args.queueRestarts(surviving.map((session) => session.ptyId))
      announceAccountRestart(
        args.copy,
        surviving.length,
        args.nextAccountLabel,
        args.otherNotMoved,
        args.review,
        surviving.filter((session) => session.fresh).length
      )
    }
  })
}

function liveCandidateSessions<T extends AccountSwitchSessionCandidate>(
  sessions: readonly T[]
): T[] {
  const layouts = useAppStore.getState().terminalLayoutsByTabId
  // Keep only candidates whose leaf still binds the exact PTY whose status and attention were checked.
  return sessions.filter(
    (session) => layouts[session.tabId]?.ptyIdsByLeafId?.[session.leafId] === session.ptyId
  )
}

/** Restarts idle resumable sessions immediately and notifies for busy/fresh ones via toast. */
export function applySmartSwitchSessions<
  T extends AccountSwitchSessionCandidate & { reason?: string }
>(args: {
  copy: AccountSwitchCopy
  sessions: readonly T[]
  nextAccountLabel: string
  extraRestarting?: number
  otherNotMoved: number
  review?: () => void
  toastId: string
  isCurrent: () => boolean
  queueRestarts: (ptyIds: string[]) => void
}): void {
  const initial = partitionSafeSwitchSessions(args.copy.agent, args.sessions)
  if (initial.safe.length === 0) {
    commitSmartSwitchSessions(args, args.sessions)
    return
  }
  const hasRemoteSafe = initial.safe.some(
    (session) => toRuntimePtyId(session.ptyId) !== session.ptyId
  )
  const hasLocalAttentionApi =
    typeof window !== 'undefined' && typeof window.api?.pty?.getTerminalAttention === 'function'
  if (!hasRemoteSafe && !hasLocalAttentionApi) {
    commitSmartSwitchSessions(args, args.sessions)
    return
  }
  const safeWorktreeIds = [...new Set(initial.safe.map((session) => session.worktreeId))]
  void Promise.all(
    safeWorktreeIds.map((worktreeId) => collectHostPtyEvidence(useAppStore.getState(), worktreeId))
  )
    .then((evidences) => {
      if (!args.isCurrent()) {
        return
      }
      const attentionByWorktreeId: Record<string, Record<string, RuntimeTerminalAttention>> = {}
      const runtimeLivenessRequiredWorktreeIds: string[] = []
      for (const evidence of evidences) {
        Object.assign(attentionByWorktreeId, evidence.attentionByWorktreeId)
        runtimeLivenessRequiredWorktreeIds.push(...evidence.runtimeLivenessRequiredWorktreeIds)
      }
      commitSmartSwitchSessions(args, liveCandidateSessions(args.sessions), {
        attentionByWorktreeId,
        runtimeLivenessRequiredWorktreeIds
      })
    })
    .catch(() => {
      if (!args.isCurrent()) {
        return
      }
      // Fail closed when host attention cannot be verified so remote drafts are never dropped.
      commitSmartSwitchSessions(args, liveCandidateSessions(args.sessions), undefined, true)
    })
}
