import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** Automatic close requires a background chat with no teammate tab or draft to retire. */
export function isHeldInChatTab(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'isSessionInBackground'>,
  sessionId: string,
  runtime?: Pick<OrcaRuntimeService, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return (
    !store.isSessionInBackground(sessionId) ||
    (teammateTabs
      ? teammateTabs.has(sessionId)
      : (runtime?.chatTabPeople(sessionId).some((person) => person !== 'owner') ?? false))
  )
}

/** Clears a closed non-host chat's background hold without touching owner tabs or worker dispatches. */
export async function clearBackgroundSessionTab(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<{ committed: boolean; error?: unknown }> {
  if (!host.deps.store.isSessionInBackground(sessionId)) {
    return { committed: true }
  }
  const obsolete = new Error('Chat tab was replaced')
  try {
    await host.setSessionTabVisibility(sessionId, false, undefined, {
      deferHiddenNotice: true,
      check: () => {
        if (host.getSessionTabId(sessionId) !== null) {
          throw obsolete
        }
      }
    })
    return { committed: true }
  } catch (error) {
    if (error === obsolete || host.getSessionTabId(sessionId) !== null) {
      return { committed: false }
    }
    host.deps.logger.warn('recording a closed chat tab failed', {
      scope: 'tab-close-hide',
      sessionId,
      error
    })
    return { committed: false, error }
  }
}

/** A system close's tabs (rule 4, teammate-rules.ts). A gone chat closes in every list that holds it;
 *  otherwise it closes for whom it was created without touching another person's tabs. */
export async function retireClosedChatTabs(
  host: StructuredAgentSessionHost,
  sessionId: string,
  surface: { tableId: string | null } | null,
  runtime:
    | Pick<OrcaRuntimeService, 'chatTabPersonOf' | 'chatTabPeople' | 'closeChatTabs'>
    | undefined,
  chatGone: true | undefined,
  retireHostSurface: () => Promise<{ error?: unknown }>
): Promise<{ error?: unknown }> {
  const person = runtime && !chatGone ? runtime.chatTabPersonOf(sessionId) : 'no-one'
  const closed = !runtime
    ? { hostList: true }
    : await runtime.closeChatTabs({
        people: person === 'no-one' ? runtime.chatTabPeople(sessionId) : [person],
        sessionId
      })
  if (closed.hostList) {
    return retireHostSurface()
  }
  return surface?.tableId === null ? clearBackgroundSessionTab(host, sessionId) : {}
}

/** Restores a reopened non-host chat's background hold so mail placement stays open without adding an owner tab. */
export async function holdBackgroundSessionTab(
  host: StructuredAgentSessionHost,
  sessionId: string
): Promise<void> {
  if (
    host.deps.store.readOnly ||
    host.deps.store.isSessionTabVisible(sessionId) ||
    host.deps.store.isSessionInBackground(sessionId) ||
    !host.deps.store.getConversation(sessionId)
  ) {
    return
  }
  const obsolete = new Error('Chat tab was opened')
  try {
    await host.setSessionTabVisibility(sessionId, false, undefined, {
      background: true,
      deferHiddenNotice: true,
      check: () => {
        if (host.getSessionTabId(sessionId) !== null) {
          throw obsolete
        }
      }
    })
  } catch (error) {
    if (error !== obsolete && host.getSessionTabId(sessionId) === null) {
      host.deps.logger.warn('recording a reopened chat background hold failed', {
        scope: 'tab-reopen-background',
        sessionId,
        error
      })
    }
  }
}
