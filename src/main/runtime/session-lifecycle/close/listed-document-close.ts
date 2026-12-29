import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { closeMobileStructuredSessionPresentation } from '../../session-tabs/chat/structured-session-tab-presentation'
import {
  closeMobileEditorSessionTab,
  type MobileEditorSessionTab
} from './close-mobile-editor-session-tab'
import {
  delegatedMobileSessionTabClose,
  refusedMobileSessionTabClose,
  type MobileSessionTabCloseOptions,
  type MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'
import type { DocumentAsk } from './tab-close-refusals'

/** Closes a listed page, chat or file. */
export class ListedDocumentClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'mainSurfaces' | 'window' | 'host' | 'sessions' | 'browser' | 'layout' | 'tabs'
    >
  ) {}

  /** `declined` answers when whoever shows it kept it; the caller awaits `closed` itself, one tick sooner than a combined outcome. */
  start(ask: DocumentAsk): {
    closed: Promise<boolean>
    declined: MobileSessionTabCloseOutcome
  } {
    const { browser } = this.deps
    const { worktreeId, options, snapshot, tab } = ask
    if (tab.type === 'browser') {
      return {
        closed: browser.mobileBrowserTabClose.close(worktreeId, snapshot, tab, options, (page) =>
          browser.browserTabClose(page)
        ),
        declined: refusedMobileSessionTabClose('retirement-owner')
      }
    }
    return {
      closed:
        tab.type === 'agent-session'
          ? this.closeChat(worktreeId, tab, options)
          : this.closeEditor(worktreeId, tab, options),
      declined: delegatedMobileSessionTabClose()
    }
  }

  private closeChat(
    worktreeId: string,
    tab: Extract<DocumentAsk['tab'], { type: 'agent-session' }>,
    options: MobileSessionTabCloseOptions
  ): Promise<boolean> {
    const { window, host, sessions, tabs } = this.deps
    return closeMobileStructuredSessionPresentation({
      tab,
      worktreeId,
      reason: options.reason,
      pinConfirmed: options.pinConfirmed ?? options.force,
      local: () => sessions.workspaceSessions.tryGetHostId(worktreeId) === LOCAL_EXECUTION_HOST_ID,
      rows: () => tabs.mobileSessionTabsByWorktree.get(worktreeId)?.tabs,
      notifier: window.windowNotifierFor(worktreeId),
      runtime: host.service
    })
  }

  private async closeEditor(
    worktreeId: string,
    tab: MobileEditorSessionTab,
    { force, pinConfirmed }: MobileSessionTabCloseOptions
  ): Promise<true> {
    const { mainSurfaces, window, layout } = this.deps
    const { notifier } = window
    await closeMobileEditorSessionTab(
      this.deps,
      {
        ...(notifier?.closeSessionTab
          ? {
              closeSessionTabInWindow: (tabId, inWorktreeId) =>
                notifier.closeSessionTab!(tabId, inWorktreeId, { force, pinConfirmed })
            }
          : {}),
        ownsMainLayoutTab: (inWorktreeId, tabId) =>
          mainSurfaces.started?.ownedTabOf(inWorktreeId, tabId)?.id === tabId,
        applyLayoutCommand: (command) => layout.applyLayoutCommand(command)
      },
      worktreeId,
      tab,
      { force, pinConfirmed }
    )
    return true
  }
}
