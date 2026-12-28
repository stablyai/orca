import type { ChatTabsDeps } from './chat-tabs-contract'
import { chatTabId, type ChatTabChange } from './agent-session-tab-layout'
import { applyWindowlessChatTabEntries } from './startup-chat-tab-batch'
import { windowlessStructuredSessionTabSaveEligible } from './structured-session-tab-presentation'
import type { StructuredSessionTabPublicationInput } from './structured-session-tab-publication'

type ChangeEligible = (change: ChatTabChange) => boolean

/** Saves chat tabs in the layout of a host with no window; a window saves its own layout, chats included. */
export class WindowlessChatTabs {
  constructor(private readonly deps: Pick<ChatTabsDeps, 'sessions' | 'tabs' | 'window'>) {}

  /** Resolves to whether the tab was still wanted when its save ran. */
  async save(
    worktreeId: string,
    chat: Pick<
      StructuredSessionTabPublicationInput,
      'agent' | 'placement' | 'sessionId' | 'tabId'
    > & { eligible?: () => boolean }
  ): Promise<boolean> {
    const tabId = chat.tabId ?? chatTabId(chat.sessionId)
    let attempted = false
    await this.change(worktreeId, [{ open: { ...chat, tabId } }], () => {
      const session = this.deps.sessions.getWorkspaceSessionForWorktree(worktreeId)
      const eligible =
        !!session &&
        chat.eligible?.() !== false &&
        windowlessStructuredSessionTabSaveEligible(chat.sessionId, tabId, session, worktreeId)
      attempted ||= eligible
      return eligible
    })
    return attempted
  }

  change(
    worktreeId: string,
    changes: readonly ChatTabChange[],
    eligible?: ChangeEligible
  ): Promise<void> {
    return this.changeMany([{ worktreeId, changes }], eligible)
  }

  changeMany(
    entries: readonly { worktreeId: string; changes: readonly ChatTabChange[] }[],
    eligible?: ChangeEligible
  ): Promise<void> {
    const { window, sessions, tabs } = this.deps
    return applyWindowlessChatTabEntries(entries, eligible, {
      queue: (queued) => tabs.queueChatTabChanges(queued),
      hasAuthoritativeWindow: () => window.hasAuthoritativeWindow(),
      sessionFor: (id) => sessions.getWorkspaceSessionForWorktree(id),
      hostIdFor: (id) => sessions.sessionHostIdOf(id),
      setSessionFor: (id, next) => sessions.setWorkspaceSessionForWorktree(id, next)
    })
  }
}
