import { chatPaneKeySessionId } from '../../../../shared/agent-session/view/chat-pane-address'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { mainAgentDoneAt } from '../../../../shared/agent-status/lifecycle/main-agent-status'

export type PromptCacheTimerEntry = number | 'requested'

export type PromptCacheAgentStatus = Pick<
  AgentStatusEntry,
  | 'state'
  | 'agentType'
  | 'workingMode'
  | 'sessionBoundary'
  | 'commandOnly'
  | 'restoredUnconfirmed'
  | 'paneSleep'
  | 'prompt'
  | 'lastAssistantMessage'
  | 'mainAgent'
  | 'stateStartedAt'
  | 'stateObservedAt'
  | 'turnEndedAt'
  | 'updatedAt'
  | 'connectionId'
  | 'mirroredFromHostId'
  | 'mirroredEvidenceReceivedAt'
>

export function isLeadTurnEndedUnderChildWork(
  entry:
    | Pick<AgentStatusEntry, 'state' | 'workingMode' | 'mainAgent' | 'sessionBoundary'>
    | undefined
): boolean {
  if (!entry || entry.sessionBoundary === true) {
    return false
  }
  if (isAgentStatusHeldOpenByChildWork(entry)) {
    return true
  }
  // Older hosts omit `mainAgent`; `workingMode === 'monitoring'` still proves the lead ended its turn.
  return (
    entry.state === 'working' && entry.workingMode === 'monitoring' && entry.mainAgent === undefined
  )
}

export function isClaudeHookWithoutRequestEvidence(
  entry:
    | Pick<
        AgentStatusEntry,
        | 'agentType'
        | 'sessionBoundary'
        | 'commandOnly'
        | 'restoredUnconfirmed'
        | 'paneSleep'
        | 'mainAgent'
        | 'prompt'
        | 'lastAssistantMessage'
      >
    | undefined
): boolean {
  return (
    entry?.agentType === 'claude' &&
    (entry.sessionBoundary === true ||
      entry.commandOnly === true ||
      entry.restoredUnconfirmed === true ||
      entry.paneSleep !== undefined ||
      (entry.mainAgent?.outcome === 'failure' && !entry.prompt && !entry.lastAssistantMessage))
  )
}

export function hasClaudeHookRequestEvidence(
  entry: Parameters<typeof isClaudeHookWithoutRequestEvidence>[0]
): boolean {
  return entry?.agentType === 'claude' && !isClaudeHookWithoutRequestEvidence(entry)
}

export function getClaudeHookRestStartedAt(
  entry: PromptCacheAgentStatus | undefined
): number | null {
  if (!entry || !hasClaudeHookRequestEvidence(entry)) {
    return null
  }
  const leadAtRest = entry.state === 'done' || isLeadTurnEndedUnderChildWork(entry)
  if (!leadAtRest) {
    return null
  }
  if (entry.mirroredFromHostId !== undefined) {
    // Replica-local receipt clock avoids remote wall-clock skew; mirrored rows keep host stateObservedAt/updatedAt.
    return entry.mirroredEvidenceReceivedAt ?? entry.stateObservedAt ?? entry.updatedAt
  }
  if (entry.connectionId !== undefined && entry.connectionId !== null) {
    // SSH rows pin stateObservedAt to working start while child work holds the row open.
    return entry.state === 'done' ? (entry.stateObservedAt ?? entry.updatedAt) : entry.updatedAt
  }
  return mainAgentDoneAt(entry) ?? entry.turnEndedAt ?? entry.stateStartedAt
}

export function canStartPromptCacheCountdown(
  currentEntry: PromptCacheTimerEntry | null | undefined,
  activeHookStatus?: Parameters<typeof isClaudeHookWithoutRequestEvidence>[0]
): boolean {
  if (typeof currentEntry === 'number' || isClaudeHookWithoutRequestEvidence(activeHookStatus)) {
    return false
  }
  return currentEntry === 'requested' || hasClaudeHookRequestEvidence(activeHookStatus)
}

export function shouldMarkPromptCacheRequestedOnWorkingTitle(args: {
  title: string | null | undefined
  activeHookStatus?: Parameters<typeof isClaudeHookWithoutRequestEvidence>[0]
  isClaudeTitle: (title: string) => boolean
}): boolean {
  const { title, activeHookStatus, isClaudeTitle } = args
  if (activeHookStatus?.agentType && activeHookStatus.agentType !== 'unknown') {
    return (
      activeHookStatus.agentType === 'claude' &&
      !isClaudeHookWithoutRequestEvidence(activeHookStatus)
    )
  }
  return Boolean(title && isClaudeTitle(title))
}

export function resolveTerminalPromptCacheTimerFromAgentStatus(args: {
  paneKey: string
  entry: PromptCacheAgentStatus | undefined
  current: PromptCacheTimerEntry | null | undefined
}): PromptCacheTimerEntry | null | 'unchanged' {
  const { paneKey, entry, current } = args
  if (chatPaneKeySessionId(paneKey) !== null || entry?.agentType !== 'claude') {
    return 'unchanged'
  }
  if (entry.sessionBoundary === true) {
    return current === undefined ? 'unchanged' : null
  }
  if (isClaudeHookWithoutRequestEvidence(entry)) {
    return 'unchanged'
  }
  const restStartedAt = getClaudeHookRestStartedAt(entry)
  if (restStartedAt !== null) {
    return typeof current === 'number' ? 'unchanged' : restStartedAt
  }
  return current === 'requested' ? 'unchanged' : 'requested'
}

export function withPromptCacheTimers<
  TPatch extends {
    agentStatusByPaneKey?: ReadonlyMap<string, PromptCacheAgentStatus>
    cacheTimerByKey?: Record<string, PromptCacheTimerEntry>
  }
>(
  patch: TPatch,
  before: {
    agentStatusByPaneKey: ReadonlyMap<string, PromptCacheAgentStatus>
    cacheTimerByKey: Record<string, PromptCacheTimerEntry>
  },
  paneKeys: ReadonlySet<string>,
  previousEntries?: ReadonlyMap<string, PromptCacheAgentStatus | undefined>
): TPatch | { cacheTimerByKey: Record<string, PromptCacheTimerEntry> } {
  if (paneKeys.size === 0) {
    return patch
  }
  const rows = patch.agentStatusByPaneKey ?? before.agentStatusByPaneKey
  let nextTimers: Record<string, PromptCacheTimerEntry> | null = null
  for (const paneKey of paneKeys) {
    const previous = previousEntries
      ? previousEntries.get(paneKey)
      : before.agentStatusByPaneKey.get(paneKey)
    const current = rows.get(paneKey)
    const base: Record<string, PromptCacheTimerEntry> =
      nextTimers ?? patch.cacheTimerByKey ?? before.cacheTimerByKey
    const next =
      previous?.agentType === 'claude' && current?.agentType !== 'claude'
        ? base[paneKey] === undefined
          ? 'unchanged'
          : null
        : resolveTerminalPromptCacheTimerFromAgentStatus({
            paneKey,
            entry: current,
            current: base[paneKey]
          })
    if (next === 'unchanged') {
      continue
    }
    const draft = (nextTimers ??= { ...base })
    if (next === null) {
      delete draft[paneKey]
    } else {
      draft[paneKey] = next
    }
  }
  if (nextTimers === null) {
    return patch
  }
  return Object.is(patch, before)
    ? { cacheTimerByKey: nextTimers }
    : { ...patch, cacheTimerByKey: nextTimers }
}

/** Tracks per-key prior rows across a batch whose draft map mutates in place on `.replace()`. */
export function createPromptCacheTimerBatchTracker(
  initialStatuses: ReadonlyMap<string, PromptCacheAgentStatus>
) {
  const previousEntries = new Map<string, PromptCacheAgentStatus | undefined>()
  return function reconcileStaged<
    TPatch extends {
      agentStatusByPaneKey?: ReadonlyMap<string, PromptCacheAgentStatus>
      cacheTimerByKey?: Record<string, PromptCacheTimerEntry>
    }
  >(
    patch: TPatch,
    before: {
      agentStatusByPaneKey: ReadonlyMap<string, PromptCacheAgentStatus>
      cacheTimerByKey: Record<string, PromptCacheTimerEntry>
    },
    paneKeys: ReadonlySet<string>
  ): TPatch | { cacheTimerByKey: Record<string, PromptCacheTimerEntry> } {
    if (paneKeys.size === 0) {
      return patch
    }
    const prevForCall = new Map<string, PromptCacheAgentStatus | undefined>()
    const nextRows = patch.agentStatusByPaneKey ?? before.agentStatusByPaneKey
    for (const paneKey of paneKeys) {
      prevForCall.set(
        paneKey,
        previousEntries.has(paneKey) ? previousEntries.get(paneKey) : initialStatuses.get(paneKey)
      )
      previousEntries.set(paneKey, nextRows.get(paneKey))
    }
    return withPromptCacheTimers(patch, before, paneKeys, prevForCall)
  }
}
