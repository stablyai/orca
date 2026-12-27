import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeSessionTabCloseReason } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { closeMobileStructuredSessionPresentation } from '../../session-tabs/chat/structured-session-tab-presentation'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import {
  closeMobileEditorSessionTab,
  type MobileEditorSessionTab
} from './close-mobile-editor-session-tab'
import {
  delegatedMobileSessionTabClose,
  refusedMobileSessionTabClose,
  type MobileSessionTabCloseOutcome
} from './mobile-session-tab-close-outcome'
import type { SessionTabClosingDeps } from './session-tab-closing-contract'
import type { DocumentAsk } from './tab-close-refusals'

/** Closes a listed page, chat or file. */
export class ListedDocumentClose {
  constructor(
    private readonly deps: Pick<
      SessionTabClosingDeps,
      'window' | 'host' | 'sessions' | 'browser' | 'layout' | 'tabs'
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
          ? this.closeChat(worktreeId, tab, options.reason)
          : this.closeEditor(worktreeId, tab, options.force),
      declined: delegatedMobileSessionTabClose()
    }
  }

  private closeChat(
    worktreeId: string,
    tab: Extract<DocumentAsk['tab'], { type: 'agent-session' }>,
    reason: RuntimeSessionTabCloseReason | undefined
  ): Promise<boolean> {
    const { window, host, sessions, tabs } = this.deps
    return closeMobileStructuredSessionPresentation({
      tab,
      worktreeId,
      reason,
      local: () => sessions.workspaceSessions.tryGetHostId(worktreeId) === LOCAL_EXECUTION_HOST_ID,
      rows: () => tabs.mobileSessionTabsByWorktree.get(worktreeId)?.tabs,
      notifier: window.windowNotifierFor(worktreeId),
      runtime: host.service
    })
  }

  private async closeEditor(
    worktreeId: string,
    tab: MobileEditorSessionTab,
    force: boolean | undefined
  ): Promise<true> {
    const { window, host, layout } = this.deps
    const { notifier } = window
    await closeMobileEditorSessionTab(
      host.service,
      {
        ...(notifier?.closeSessionTab
          ? {
              closeSessionTabInWindow: (tabId, inWorktreeId) =>
                notifier.closeSessionTab!(tabId, inWorktreeId, { force })
            }
          : {}),
        ownsMainLayoutTab: (inWorktreeId, tabId) =>
          startedMainTerminalSurfaces(host.service)?.ownedTabOf(inWorktreeId, tabId)?.id === tabId,
        applyLayoutCommand: (command) => layout.applyLayoutCommand(command)
      },
      worktreeId,
      tab,
      force
    )
    return true
  }
}
