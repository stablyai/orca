import {
  useAppStateViewActive,
  useAppViewExternalStore,
  useAppStateValue
} from '@/store/retained-views/app-state-view'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isAgentSessionConversationName } from '../../../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type {
  AgentSessionStatusSummary,
  AgentSessionNamingError,
  AgentSessionConversationName
} from '../../../../../shared/agent-session/agent-session-wire'
import {
  structuredAgentSessionOwnerForTab,
  structuredAgentSessionTargetForHost
} from '../session-ownership/structured-agent-session-owner'
import {
  getStructuredAgentSessionStatusFeed,
  type StructuredAgentSessionStatusFeedOwner
} from '../status/structured-agent-session-status-feed'
import { agentSessionShownName } from '../../../../../shared/agent-session/conversation-naming/agent-session-fork-name'
import {
  structuredChatForkSourceId,
  structuredChatForkSourceSavedName,
  structuredChatNameReadsSource
} from './structured-chat-shown-name'
import { defaultAgentChatLabel } from '../../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection,
  subscribeToNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'

const noSubscription = (): (() => void) => () => {}

/**
 * The owning host's saved name for one native chat, read from that host's status feed. Its naming
 * snapshot carries every saved chat's name, so the name outlives tabs and Vault results; null while
 * unnamed, unpublished, or from a host that predates the field.
 */
export function useStructuredConversationName(
  executionHostId: string | null | undefined,
  sessionId: string | null | undefined
): string | null {
  return useStructuredChatNaming(executionHostId, sessionId).name
}

export type StructuredChatNaming = Readonly<{
  /** The shown name: an older fork's appended " fork" is dropped, as its mark replaces it. */
  name: string | null
  /** The chat this one was forked from; null when it is not a fork or its host predates the mark. */
  forkSourceId: string | null
  /** True when the host's saved name came from an explicit user rename. */
  userNamed: boolean
}>

/** The chat's shown name and fork mark. Reads its source only for an older fork's title, so a plain
 *  chat or new fork holds one session subscription, as the name alone did. */
export function useStructuredChatNaming(
  executionHostId: string | null | undefined,
  sessionId: string | null | undefined
): StructuredChatNaming {
  const note = useStructuredSessionSummaryField(executionHostId, sessionId, (summary) => summary)
  const sourceId = structuredChatNameReadsSource(note ?? undefined)
  const sourceSavedName = useStructuredSessionSummaryField(
    executionHostId,
    sourceId,
    (_summary, feed) => (note ? (structuredChatForkSourceSavedName(feed, note) ?? null) : null)
  )
  return useMemo(() => {
    // Unchecked wire data from a paired host: drop a name no record store would hold.
    const shown = note ? agentSessionShownName(note, sourceSavedName ?? undefined) : null
    return {
      name: isAgentSessionConversationName(shown) ? shown : null,
      forkSourceId: structuredChatForkSourceId(note ?? undefined),
      userNamed: note?.conversationNameSource === 'user'
    }
  }, [note, sourceSavedName])
}

const NAMING_ERROR_MESSAGE_LIMIT = 1024

/** Why the owning host could not name this chat, while it still applies; null otherwise. */
export function useStructuredConversationNamingError(
  executionHostId: string | null | undefined,
  sessionId: string | null | undefined
): AgentSessionNamingError | null {
  return useStructuredSessionSummaryField(executionHostId, sessionId, (summary) => {
    const error = summary?.namingError
    // Unchecked wire data: keep the published object itself so the snapshot stays stable.
    return typeof error?.message === 'string' &&
      error.message.length > 0 &&
      error.message.length <= NAMING_ERROR_MESSAGE_LIMIT &&
      typeof error.failedAt === 'number'
      ? error
      : null
  })
}

function useStructuredSessionSummaryField<T>(
  executionHostId: string | null | undefined,
  sessionId: string | null | undefined,
  read: (
    summary: AgentSessionConversationName | undefined,
    feed: StructuredAgentSessionStatusFeedOwner
  ) => T | null | undefined
): T | null {
  const viewActive = useAppStateViewActive()
  const feed = useMemo(() => {
    const target = structuredAgentSessionTargetForHost(executionHostId)
    return target ? getStructuredAgentSessionStatusFeed(target) : null
  }, [executionHostId])
  const watched = sessionId ? feed : null
  useEffect(() => (viewActive ? watched?.activate() : undefined), [viewActive, watched])
  const subscribe = useCallback(
    (listener: () => void) =>
      watched && sessionId ? watched.subscribeSession(sessionId, listener) : noSubscription(),
    [watched, sessionId]
  )
  return useAppViewExternalStore(
    subscribe,
    () =>
      watched && sessionId
        ? (read(watched.getNamingSnapshot().get(sessionId), watched) ?? null)
        : null,
    () => null
  )
}

type ChatTabSource = Pick<Tab, 'entityId' | 'worktreeId' | 'executionHostId'> | undefined

function useTabOwner(tab: ChatTabSource) {
  return useAppStateValue((state) => (tab ? structuredAgentSessionOwnerForTab(state, tab) : null))
}

// A retained summary from a disconnected host cannot attest that its workers still run.
export function useStructuredChatTabWorkerActivity(
  tab: ChatTabSource
): AgentSessionStatusSummary['workerTabActivity'] | null {
  const owner = useTabOwner(tab)
  const id = tab?.entityId
  return useStructuredSessionSummaryField(owner, id, (_, feed) => {
    if (!id || feed.getSessionObservation(id) !== 'live') {
      return null
    }
    const value = feed.getSnapshot().get(id)?.workerTabActivity
    return value === 'running' || value === 'needs-you' || value === 'running-and-needs-you'
      ? value
      : null
  })
}

/** The saved name for the chat an open tab shows, from the host recorded on that tab. */
export function useStructuredChatTabConversationName(tab: ChatTabSource): string | null {
  return useStructuredChatTabNaming(tab).name
}

/** The open tab's shown name and fork mark, from the host recorded on that tab. */
export function useStructuredChatTabNaming(tab: ChatTabSource): StructuredChatNaming {
  const owner = useTabOwner(tab)
  return useStructuredChatNaming(owner, tab?.entityId)
}

/** The tab's chat, its owning host and its naming failure, for the tab's hover card. */
export function useStructuredChatTabNamingFailure(
  tab: ChatTabSource
): StructuredChatTabNamingFailure | null {
  const owner = useTabOwner(tab)
  const error = useStructuredConversationNamingError(owner, tab?.entityId)
  const sessionId = tab?.entityId
  return useMemo(
    () => (error && sessionId ? { sessionId, executionHostId: owner, error } : null),
    [error, owner, sessionId]
  )
}

export type StructuredChatTabNamingFailure = {
  sessionId: string
  executionHostId: string | null
  error: AgentSessionNamingError
}

/** Next-turn agent staged on a pre-work empty chat tab (`summary.status === null`), or null. */
export function useStructuredChatTabPreWorkStagedAgent(tab: ChatTabSource): string | null {
  const owner = useTabOwner(tab)
  const sessionId = tab?.entityId
  const viewActive = useAppStateViewActive()
  const feed = useMemo(() => {
    const target = structuredAgentSessionTargetForHost(owner)
    return target ? getStructuredAgentSessionStatusFeed(target) : null
  }, [owner])
  const watched = sessionId ? feed : null
  useEffect(() => (viewActive ? watched?.activate() : undefined), [viewActive, watched])
  const subscribeFeed = useCallback(
    (listener: () => void) =>
      watched && sessionId ? watched.subscribeSession(sessionId, listener) : noSubscription(),
    [watched, sessionId]
  )
  const hostState = useAppViewExternalStore(
    subscribeFeed,
    () => {
      if (!watched || !sessionId) {
        return null
      }
      const summary = watched.getSnapshot().get(sessionId)
      if (!summary || summary.status !== null) {
        return null
      }
      return summary.stagedTargetSelection?.agent ?? ''
    },
    () => null
  )
  const scopeKey = sessionId ? structuredAgentSessionDraftScopeKey(sessionId) : null
  const subscribeDraft = useCallback(
    (listener: () => void) =>
      scopeKey && hostState !== null
        ? subscribeToNativeChatComposerDraft(scopeKey, listener)
        : noSubscription(),
    [scopeKey, hostState]
  )
  const draftSelection = useAppViewExternalStore(
    subscribeDraft,
    () =>
      scopeKey && hostState !== null
        ? readNativeChatComposerDraft(scopeKey).targetSelection
        : undefined,
    () => undefined
  )
  type DraftTargetSelection = typeof draftSelection
  const [hostClear, setHostClear] = useState<{
    sessionId: string | undefined
    lastHost: string
    lastHostDraft: DraftTargetSelection
    suppressedDraft: DraftTargetSelection
  }>({ sessionId, lastHost: '', lastHostDraft: undefined, suppressedDraft: undefined })
  const currentHost = hostState ?? ''
  let nextLastHost = hostClear.sessionId === sessionId ? hostClear.lastHost : ''
  let nextLastHostDraft = hostClear.sessionId === sessionId ? hostClear.lastHostDraft : undefined
  let suppressedDraft = hostClear.sessionId === sessionId ? hostClear.suppressedDraft : undefined
  if (currentHost) {
    nextLastHost = currentHost
    nextLastHostDraft = draftSelection?.agent === currentHost ? draftSelection : undefined
    suppressedDraft = undefined
  } else if (nextLastHost) {
    suppressedDraft =
      draftSelection !== undefined &&
      draftSelection === nextLastHostDraft &&
      draftSelection.agent === nextLastHost
        ? draftSelection
        : undefined
    nextLastHost = ''
    nextLastHostDraft = undefined
  } else if (suppressedDraft !== undefined && draftSelection !== suppressedDraft) {
    suppressedDraft = undefined
  }
  if (
    hostClear.sessionId !== sessionId ||
    hostClear.lastHost !== nextLastHost ||
    hostClear.lastHostDraft !== nextLastHostDraft ||
    hostClear.suppressedDraft !== suppressedDraft
  ) {
    setHostClear({
      sessionId,
      lastHost: nextLastHost,
      lastHostDraft: nextLastHostDraft,
      suppressedDraft
    })
  }
  // Clear only the exact stale local draft pick that matched the cleared host selection so offscreen remounts cannot resurrect it without clobbering newer picks.
  useEffect(() => {
    if (
      scopeKey &&
      suppressedDraft !== undefined &&
      readNativeChatComposerDraft(scopeKey).targetSelection === suppressedDraft
    ) {
      setNativeChatComposerTargetSelection(scopeKey, undefined)
    }
  }, [scopeKey, suppressedDraft])
  if (hostState === null) {
    return null
  }
  const effectiveDraft =
    draftSelection !== undefined && draftSelection === suppressedDraft
      ? null
      : (draftSelection?.agent ?? null)
  return hostState || effectiveDraft || null
}

/** Resolve a pre-work empty chat tab's icon agent and default label without touching renamed, started, or bot tabs. */
export function resolvePreWorkChatTabPresentation(args: {
  baseAgent: string | undefined
  preWorkStagedAgent: string | null
  tabLabel: string
  conversationName: string | null
  customLabel: string | null | undefined
  userNamed: boolean
  isBotChat: boolean
}): { agent: string | undefined; label: string } {
  if (args.isBotChat || !args.preWorkStagedAgent) {
    return { agent: args.baseAgent, label: args.tabLabel }
  }
  const canRewriteLabel =
    !args.conversationName &&
    !args.customLabel &&
    !args.userNamed &&
    args.tabLabel === defaultAgentChatLabel(args.baseAgent)
  return {
    agent: args.preWorkStagedAgent,
    label: canRewriteLabel ? defaultAgentChatLabel(args.preWorkStagedAgent) : args.tabLabel
  }
}

/** Reactive pre-work icon agent and default label for an agent-session tab row. */
export function useStructuredChatTabPreWorkPresentation(
  tab:
    | Pick<Tab, 'entityId' | 'worktreeId' | 'executionHostId' | 'agentSessionAgent' | 'customLabel'>
    | undefined,
  liveAgent: string | undefined,
  tabLabel: string,
  conversationName: string | null,
  userNamed: boolean,
  isBotChat: boolean
): { agent: string | undefined; label: string } | null {
  const preWorkStagedAgent = useStructuredChatTabPreWorkStagedAgent(isBotChat ? undefined : tab)
  return tab
    ? resolvePreWorkChatTabPresentation({
        baseAgent: liveAgent ?? tab.agentSessionAgent,
        preWorkStagedAgent,
        tabLabel,
        conversationName,
        customLabel: tab.customLabel,
        userNamed,
        isBotChat
      })
    : null
}
