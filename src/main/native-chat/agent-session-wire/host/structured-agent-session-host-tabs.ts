import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import { seedSavedStructuredSessionTabs } from '../observations/structured-agent-session-saved-status'
import { retainsClosedChat } from '../observations/structured-agent-session-closed-chats'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import type {
  AgentSessionExecutionLocation,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { AgentSessionTabVisibilityOptions } from '../../../runtime/agent-session/records/agent-session-tab-change-stamps'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

/** Retire durable tabs/restart offers together; advisory recovery bookkeeping must never block chat close. */
export async function setStructuredAgentSessionTabVisibility(
  host: {
    deps: {
      logger: StructuredAgentSessionLogger
      store: {
        setSessionTabVisibility: (
          sessionId: string,
          visible: boolean,
          tabId?: string,
          options?: AgentSessionTabVisibilityOptions
        ) => Promise<void>
      }
      onSessionTabHidden?: (sessionId: string, tabId?: string) => void
    }
    restartResume: { dismiss: (sessionIds: readonly string[]) => Promise<number> }
  },
  sessionId: string,
  visible: boolean,
  tabId?: string,
  options?: AgentSessionTabVisibilityOptions
): Promise<void> {
  await (options
    ? host.deps.store.setSessionTabVisibility(sessionId, visible, tabId, options)
    : host.deps.store.setSessionTabVisibility(sessionId, visible, tabId))
  if (!visible) {
    dismissRecovery(host, [sessionId])
  }
}

function dismissRecovery(
  host: Parameters<typeof setStructuredAgentSessionTabVisibility>[0],
  sessionIds: readonly string[]
): void {
  void host.restartResume.dismiss(sessionIds).catch(() => {
    host.deps.logger.warn('forgetting recovery records on chat close failed', {
      scope: 'tab-close-recovery-dismiss',
      sessionId: sessionIds[0]
    })
  })
}

export type StructuredAgentSessionTab = {
  sessionId: string
  workspaceId: string
  agent: AgentSessionRecord['provider']
}

type LocationSyncSession = {
  journal: { identity: { workspaceId: string } }
  params: { location: AgentSessionExecutionLocation }
}

type TabSessions = Map<
  string,
  LocationSyncSession & {
    child?: unknown
    params: { location: AgentSessionExecutionLocation; provider: AgentSessionRecord['provider'] }
  }
>

export function syncStructuredSessionLocationFromStore(
  store: Pick<AgentSessionRecordStore, 'getRecord'>,
  sessionId: string,
  session: LocationSyncSession
): AgentSessionRecord | null {
  const current = store.getRecord(sessionId)
  if (!current) {
    return null
  }
  session.params = { ...session.params, location: current.location }
  session.journal.identity.workspaceId = current.location.workspaceId
  return current
}

export function createStructuredAgentSessionTabSurface(
  host: Parameters<typeof setStructuredAgentSessionTabVisibility>[0] & {
    deps: Pick<
      StructuredAgentSessionHostDeps,
      'recoveryCapsule' | 'now' | 'onSessionAtRest' | 'isBotHome' | 'isWorkerChat'
    > & {
      store: Pick<
        AgentSessionRecordStore,
        | 'getVisibleSessionTabIndex'
        | 'getSessionTabId'
        | 'showSessionTabs'
        | 'getConversation'
        | 'getRecord'
        | 'listConversations'
        | 'listVisibleSessionIds'
        | 'isSessionTabVisible'
        | 'isSessionInBackground'
        | 'setUserDone'
      >
    }
  },
  sessions: TabSessions,
  delivery: Pick<
    StructuredAgentSessionClientDelivery,
    | 'closeSession'
    | 'forgetStatus'
    | 'publishStatus'
    | 'publishSavedStatusGroup'
    | 'readStatusSummary'
    | 'removeStatus'
  >,
  recover: (ids: readonly string[]) => Promise<void>
) {
  const visibilityListeners = new Set<(id: string) => void>()
  function publishVisibility(sessionId: string, visible: boolean, background = false): void {
    for (const listener of visibilityListeners) {
      try {
        listener(sessionId)
      } catch (error) {
        host.deps.logger.warn('tab listener failed', { scope: 'tab-visibility', sessionId, error })
      }
    }
    delivery.publishStatus(sessionId)
    // Tab visibility and handle closure jointly determine status-row lifetime.
    if (!visible && !sessions.get(sessionId)?.child) {
      const removed =
        !background &&
        !sessions.has(sessionId) &&
        removeClosedChatStatus(host.deps.store, delivery, sessionId)
      if (!removed) {
        delivery.forgetStatus(sessionId)
      }
    }
  }

  /** A failed check lists nothing rather than fail the close. */
  function staysListed(sessionId: string): boolean {
    try {
      const record = host.deps.store.getConversation(sessionId)
      return (
        record !== null &&
        retainsClosedChat(host.deps, record, delivery.readStatusSummary(sessionId)?.status)
      )
    } catch (error) {
      host.deps.logger.warn('deciding whether a closed chat stays listed failed', {
        scope: 'closed-chat-list',
        sessionId,
        error
      })
      return false
    }
  }

  return {
    onVisibilityChanged(listener: (id: string) => void) {
      visibilityListeners.add(listener)
      return () => visibilityListeners.delete(listener)
    },
    finishHiddenSessionTabs: (ids: readonly string[]) => {
      dismissRecovery(host, ids)
      for (const id of ids) {
        try {
          publishVisibility(id, false)
        } catch (error) {
          host.deps.logger.warn('publishing a closed chat failed', {
            scope: 'tab-close-hide',
            sessionId: id,
            error
          })
        }
      }
    },
    rekeyWorkspaceLocations: (sessionIds: readonly string[]): void => {
      const atRest: { conversation: AgentSessionConversationView; markerAt?: number }[] = []
      for (const sessionId of sessionIds) {
        const session = sessions.get(sessionId)
        if (session) {
          if (syncStructuredSessionLocationFromStore(host.deps.store, sessionId, session)) {
            delivery.publishStatus(sessionId)
          }
          continue
        }
        if (!host.deps.store.getRecord(sessionId)) {
          continue
        }
        const previous = delivery.readStatusSummary(sessionId)
        if (previous) {
          const conversation = host.deps.store.getConversation(sessionId)
          delivery.forgetStatus(sessionId)
          if (conversation && host.deps.store.isSessionTabVisible(sessionId)) {
            const markerAt =
              !conversation.lastTurn && previous.status !== null
                ? previous.statusStartedAt
                : undefined
            atRest.push({ conversation, markerAt })
          }
        }
      }
      if (atRest.length > 0) {
        delivery.publishSavedStatusGroup((publish) => {
          for (const entry of atRest) {
            publish(entry.conversation, entry.markerAt)
          }
        })
      }
    },
    listSessionTabs: (): StructuredAgentSessionTab[] =>
      host.deps.store.listVisibleSessionIds().flatMap((sessionId) => {
        const record = host.deps.store.getConversation(sessionId)
        return record
          ? [{ sessionId, workspaceId: record.location.workspaceId, agent: record.provider }]
          : []
      }),
    isSessionTabVisible: (id: string) => host.deps.store.isSessionTabVisible(id),
    seedSessionTabs: (ids?: readonly string[]): Promise<void> =>
      seedSavedStructuredSessionTabs(
        host.deps,
        ids,
        (visit) =>
          delivery.publishSavedStatusGroup((publish) =>
            visit((record, markerAt) => {
              publish(record, markerAt)
            })
          ),
        recover
      ),
    getPersistedVisibleSessionTabIndex: () => host.deps.store.getVisibleSessionTabIndex(),
    getSessionTabId: (sessionId: string): string | null =>
      host.deps.store.getSessionTabId(sessionId),
    showSessionTabs: async (sessionIds: readonly string[]) => {
      const result = await host.deps.store.showSessionTabs(sessionIds)
      sessionIds.forEach((id) => publishVisibility(id, true))
      return result
    },
    notifySessionTabHidden: (sessionId: string, tabId?: string): void =>
      notifyTabHidden(host, sessionId, tabId),
    setSessionTabVisibility: async (
      sessionId: string,
      visible: boolean,
      tabId?: string,
      /** Defer hidden notices while a failed close could restore visibility. */
      options?: {
        deferHiddenNotice?: boolean
        check?: () => void
        writerFence?: Int32Array
        capture?: (tabId: string | null) => void
        /** Hide the tab but keep the chat open: it works on with no tab. */
        background?: boolean
        /** The user closed the tab, so the chat stays listed as closed where it may. */
        userClose?: boolean
      }
    ): Promise<void> => {
      let actualId: string | null = null
      const userClose =
        !visible && !options?.background && options?.userClose === true && staysListed(sessionId)
      await setStructuredAgentSessionTabVisibility(host, sessionId, visible, tabId, {
        check: options?.check,
        writerFence: options?.writerFence,
        capture: (id) => {
          actualId = id
          options?.capture?.(id)
        },
        background: options?.background,
        ...(userClose ? { userClose } : {}),
        ...(visible || userClose ? { now: host.deps.now?.() ?? Date.now() } : {})
      })
      if (!visible && !options?.deferHiddenNotice) {
        notifyTabHidden(host, sessionId, actualId ?? undefined)
      }
      publishVisibility(sessionId, visible, options?.background)
    },
    /** Moves a chat to Done or takes it out; false when it is not Done afterwards, as for one no
     *  list keeps. */
    setSessionDone: async (sessionId: string, done: boolean): Promise<boolean> =>
      (!done || staysListed(sessionId)) &&
      host.deps.store.setUserDone(sessionId, done, host.deps.now?.() ?? Date.now()),
    /** Closing a chat with neither a tab nor a background run removes its row; before
     *  `closeSession`, so that close skips `revokeLive` while still cancelling queued publishes. */
    closeSession: ((sessionId, options) => {
      if (!options.listed && !host.deps.store.isSessionInBackground(sessionId)) {
        removeClosedChatStatus(host.deps.store, delivery, sessionId)
      }
      delivery.closeSession(sessionId, options)
      // Told here too: work still counted as running when the chat closes reports no end.
      host.deps.onSessionAtRest?.(sessionId)
    }) satisfies StructuredAgentSessionClientDelivery['closeSession']
  }
}

/** A closed chat with no tab leaves every reader's status list; false once its record is gone. */
function removeClosedChatStatus(
  store: Pick<AgentSessionRecordStore, 'getConversation'>,
  delivery: Pick<StructuredAgentSessionClientDelivery, 'removeStatus'>,
  sessionId: string
): boolean {
  const record = store.getConversation(sessionId)
  if (!record) {
    return false
  }
  delivery.removeStatus([{ sessionId, agent: record.provider }])
  return true
}

function notifyTabHidden(
  host: Parameters<typeof setStructuredAgentSessionTabVisibility>[0],
  sessionId: string,
  tabId?: string
): void {
  try {
    host.deps.onSessionTabHidden?.(sessionId, tabId)
  } catch (error) {
    host.deps.logger.warn('a chat tab close listener failed', {
      scope: 'tab-hidden-listener',
      sessionId,
      error
    })
  }
}
