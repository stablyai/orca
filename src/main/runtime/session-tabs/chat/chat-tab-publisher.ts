import { isReopenedChatTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import type { PersonChatTabPublication } from './person-chat-tab-publication'
import {
  admitStructuredSessionTabPublication,
  projectStructuredSessionTab,
  type StructuredSessionRawPublicationInput
} from './structured-session-tab-publication'

export type ChatTabPublisherHost = {
  readonly surfaces: Parameters<typeof projectStructuredSessionTab>[0]
  /** True when the tab went to a teammate's own list instead of the host's. */
  publishToPerson(input: PersonChatTabPublication): boolean
  prepareStartup(): Promise<void>
  restoreTabs(): Promise<void>
  saveTab(
    workspaceId: string,
    tab: PersonChatTabPublication & { eligible: () => boolean }
  ): Promise<boolean>
  savedOrderOf(workspaceId: string): MainSessionTabRows | undefined
  presentationOf(sessionId: string): { worktreeId: string; tabId: string } | null
  emit(snapshot: RuntimeMobileSessionTabsSnapshot): void
}

/** Opens a chat's tab: saved in the layout that owns it, then shown in the published list. */
export class ChatTabPublisher {
  constructor(private readonly host: ChatTabPublisherHost) {}

  /** The one chat tab write. `person` is whom it is for, always named by the writer: a teammate's
   *  in their own Home goes to their own list, any other to the host's (teammate-rules.ts, rule 4). */
  async publish(input: PersonChatTabPublication): Promise<void> {
    input.workspaceAuthority?.check()
    if (this.host.publishToPerson(input)) {
      return
    }
    const { tabId, current, eligible } = await admitStructuredSessionTabPublication(input, () =>
      input.workspaceAuthority ? this.host.prepareStartup() : this.host.restoreTabs()
    )
    if (!eligible()) {
      throw new Error('Chat tab publication was superseded')
    }
    let savedOrder: MainSessionTabRows | undefined
    // Window creates retain the window's own placement decision.
    if (!input.placedByWindow) {
      const saving = this.host.saveTab(input.workspaceId, {
        ...input,
        eligible,
        ...(tabId ? { tabId } : {})
      })
      input.workspaceAuthority?.saving(saving.then(() => undefined))
      // Captured placement waits for its owner; ordinary opens retain their queued-save lifetime.
      const attempted = input.placement ? await saving : false
      if (attempted) {
        savedOrder = this.host.savedOrderOf(input.workspaceId)
        if (
          !savedOrder?.tabs.some(
            (tab) =>
              tab.type === 'agent-session' &&
              tab.sessionId === input.sessionId &&
              (tab.id === tabId || (!isReopenedChatTabId(tab.id) && !isReopenedChatTabId(tabId)))
          )
        ) {
          // A refused save can fall back to a live tab. A newer reopen still wins.
          if (
            !input.placement?.bestEffort ||
            savedOrder?.tabs.some(
              (tab) => tab.type === 'agent-session' && tab.sessionId === input.sessionId
            )
          ) {
            throw new Error('Chat tab publication was superseded')
          }
          savedOrder = undefined
        }
      }
    }
    this.project({ ...input, tabId, eligible, savedOrder })
    input.workspaceAuthority?.committed()
    if (!eligible()) {
      throw new Error('Chat tab publication was superseded')
    }
    input.capture?.({
      tableId: current ?? null,
      presentation: {
        raw: this.host.presentationOf(input.sessionId),
        saved: input.placedByWindow ? [] : [{ worktreeId: input.workspaceId, tabId }]
      }
    })
  }

  /** The caller owns the store write; this publishes only its current raw surface. */
  project(input: StructuredSessionRawPublicationInput): void {
    // Publication supplies the owner's result, including an explicit absence; direct restores read it.
    const savedOrder =
      'savedOrder' in input
        ? input.savedOrder
        : !input.placedByWindow
          ? this.host.savedOrderOf(input.workspaceId)
          : undefined
    projectStructuredSessionTab(this.host.surfaces, { ...input, savedOrder }, (snapshot) =>
      this.host.emit(snapshot)
    )
  }
}
