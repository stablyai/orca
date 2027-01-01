// Which terminals an account switch can restart safely now, and the restart or held notice it shows.

import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { agentTurnEndedUncleanly } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { conversationAgentOf } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import type { RuntimeTerminalAttention } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { collectHostPtyEvidence } from '../agent-session/hibernation/agent-hibernation-host-evidence'
import { lastInputBlocksHibernation } from '../agent-session/hibernation/agent-hibernation-input-guard'
import {
  hasUnsettledOrUnknownDispatch,
  latestFinite,
  toRuntimePtyId
} from '../agent-session/hibernation/agent-hibernation-pane-eligibility'
import type { AccountSwitchCopy } from './account-switch-copy'
import {
  announceAccountRestart,
  announceHeldAccountSessions,
  heldBusyOrFreshNote,
  heldUnsentNote,
  switchedElsewhereNote
} from './account-switch-toasts'
import type { AccountSwitchSessionCandidate } from './account-switch-prompt'

type SwitchHostAttention = {
  attentionByWorktreeId: Record<string, Record<string, RuntimeTerminalAttention>>
  runtimeLivenessRequiredWorktreeIds: readonly string[]
}

type LocalPaneIdleState = 'idle' | 'busy' | 'uncertain'

/** Classifies a pane from renderer-local status and draft input only (without host attention). */
export function classifyPaneLocalIdleState(
  state: Pick<AppState, 'agentStatusByPaneKey' | 'lastTerminalInputAtByPaneKey'>,
  agent: AccountSwitchCopy['agent'] | 'codex',
  paneKey: string
): LocalPaneIdleState {
  const entry = state.agentStatusByPaneKey.get(paneKey)
  if (!entry || conversationAgentOf(entry.agentType, entry.harness) !== agent) {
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
function partitionSafeSwitchSessions<T extends AccountSwitchSessionCandidate & { reason?: string }>(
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

type SwitchSessionsArgs = {
  copy: AccountSwitchCopy
  nextAccountLabel: string
  extraRestarting?: number
  otherNotMoved: number
  review?: () => void
  toastId: string
  isCurrent: () => boolean
  queueRestarts: (ptyIds: string[], promptsReadAt?: number) => void
}

/** Restarts every session of a switch made on the CLI or a phone except those that may have unsent text. */
export function restartSessionsWithoutUnsentText(
  args: SwitchSessionsArgs & {
    sessions: readonly AccountSwitchSessionCandidate[]
    unsentPtyIds: readonly string[]
    promptsReadAt?: number
    previousAccountLabel: string
  }
): void {
  const unsent = new Set(args.unsentPtyIds)
  const held = args.sessions.filter((session) => unsent.has(session.ptyId))
  restartAndAnnounce(
    args,
    args.sessions.filter((session) => !unsent.has(session.ptyId)),
    held,
    heldUnsentNote(held.length, args.previousAccountLabel),
    switchedElsewhereNote(args.previousAccountLabel, args.nextAccountLabel),
    args.promptsReadAt
  )
}

function commitSmartSwitchSessions<T extends AccountSwitchSessionCandidate & { reason?: string }>(
  args: SwitchSessionsArgs,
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
  restartAndAnnounce(args, safe, held, heldBusyOrFreshNote(held.length, busyCount, freshCount))
}

function restartAndAnnounce(
  args: SwitchSessionsArgs,
  safe: readonly AccountSwitchSessionCandidate[],
  held: readonly (AccountSwitchSessionCandidate & { reason?: string })[],
  heldNote: string,
  switchNote?: string,
  promptsReadAt?: number
): void {
  if (safe.length > 0) {
    args.queueRestarts(
      safe.map((session) => session.ptyId),
      promptsReadAt
    )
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
        0,
        switchNote
      )
    }
    return
  }
  announceHeldAccountSessions({
    copy: args.copy,
    nextAccountLabel: args.nextAccountLabel,
    switchNote,
    restartedCount,
    heldCount: held.length,
    heldNote,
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
>(args: SwitchSessionsArgs & { sessions: readonly T[] }): void {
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
