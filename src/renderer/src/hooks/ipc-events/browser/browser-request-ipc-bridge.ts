import { translate } from '@/i18n/i18n'
import { closeAndReply, closeBrowserTabWithReply } from './browser-tab-close-with-reply'
import { replyOnceInLayout } from './browser-tab-create-reply'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { useAppStore } from '../../../store/index'
import { acquireBrowserAutomationBootstrapLease } from './browser-automation-bootstrap-lease'
import {
  browserTabSplitTarget,
  existingBrowserPaneGroupId,
  splitCallerWorktreeId
} from './browser-tab-split-placement'
import {
  findBrowserTabWorktreeId,
  isBrowserWorkspaceOwnedByPairedServer,
  isDesktopRenderedBrowserTab,
  resolveRemoteCliBrowserWorkspace
} from './browser-request-workspace-owner'

function pairedServerWorkspaceError(): string {
  return translate(
    'browser.request.pairedServerWorkspace',
    "This workspace runs on a paired server. Use that server's browser tabs."
  )
}

// Why after restore: main holds extension tab requests until a restored workspace can take them.
// Register after registerBrowserRequestIpcBridge, whose listener takes those requests.
export function signalBrowserTabRequestsReadyAfterRestore(unsubs: (() => void)[]): void {
  if (useAppStore.getState().workspaceSessionReady) {
    window.api.ui.browserTabRequestsReady?.()
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.workspaceSessionReady) {
      unsubscribe()
      window.api.ui.browserTabRequestsReady?.()
    }
  })
  unsubs.push(unsubscribe)
}

// Route by proven workspace owner, not Active Server; this desktop’s runtime requests its own pages regardless of focus (#22275).
export function registerBrowserRequestIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRequestRemoteCliBrowserScope((data) => {
      let workspaceId: string | null = null
      try {
        workspaceId = resolveRemoteCliBrowserWorkspace(useAppStore.getState(), data)
      } catch {
        // Why: an owner this window cannot prove is a refusal, never a pass.
        workspaceId = null
      }
      window.api.ui.replyRemoteCliBrowserScope({ requestId: data.requestId, workspaceId })
    })
  )
  unsubs.push(
    window.api.ui.onRequestTabCreate((data) => {
      try {
        const store = useAppStore.getState()
        // Why the fallback last: an extension's tab goes where its profile was last used only when
        // nothing is active, and only to a workspace this window still knows.
        const fallbackWorktreeId =
          data.fallbackWorktreeId && store.getKnownWorktreeById(data.fallbackWorktreeId)
            ? data.fallbackWorktreeId
            : null
        const worktreeId =
          data.worktreeId ??
          (data.split ? splitCallerWorktreeId(store, data.splitFromTabId) : undefined) ??
          store.activeWorktreeId ??
          fallbackWorktreeId
        if (!worktreeId) {
          window.api.ui.replyTabCreate({
            requestId: data.requestId,
            error: translate('auto.hooks.useIpcEvents.f000b2ff76', 'No active worktree')
          })
          return
        }
        // Why only the fallback: main resolved an explicit id against its own catalog already.
        if (!data.worktreeId && isBrowserWorkspaceOwnedByPairedServer(store, worktreeId)) {
          window.api.ui.replyTabCreate({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        // A paired desktop's page joins the tab it named (main sends one only with the switch on).
        const joinedTab = data.browserTabId
          ? (store.browserTabsByWorktree[worktreeId] ?? []).find(
              (tab) => tab.id === data.browserTabId
            )
          : undefined
        if (data.browserTabId && !joinedTab) {
          // Refused before any page starts; the catch answers with the code.
          throw new Error('browser_tab_not_found')
        }
        const joinedPage = joinedTab
          ? store.createBrowserPage(joinedTab.id, data.url, {
              title: data.url,
              ...(data.browserPageId ? { browserPageId: data.browserPageId } : {}),
              browserRuntimeEnvironmentId: null,
              activate: data.activate === true
            })
          : null
        if (joinedPage) {
          acquireBrowserAutomationBootstrapLease(worktreeId, joinedPage.id)
          replyOnceInLayout(data.requestId, joinedPage.id, joinedPage.id)
          return
        }
        // Why: CLI-created tabs should land in the active browser tab's group, not the terminal's UI-active group.
        const activeBrowserTabId = store.activeBrowserTabIdByWorktree[worktreeId]
        const activeBrowserUnifiedTab = activeBrowserTabId
          ? (store.unifiedTabsByWorktree[worktreeId] ?? []).find(
              (t) => t.contentType === 'browser' && t.entityId === activeBrowserTabId
            )
          : undefined

        const browserPaneGroupId = data.split
          ? existingBrowserPaneGroupId(
              store,
              worktreeId,
              data.splitFromTabId,
              activeBrowserUnifiedTab?.groupId
            )
          : undefined

        // A paired desktop drew the tab under its page id; any other caller's is minted here.
        const createdPageId =
          data.browserPageId ?? (ORCA_LAYOUT_OWNER_IS_MAIN ? createBrowserUuid() : undefined)
        // Foreground explicit user opens; agent/automation/paired-device background opens stay in the browser group without moving this host’s view.
        const workspace = store.createBrowserTab(worktreeId, data.url, {
          title: data.url,
          browserPageId: createdPageId,
          // Named by its page in main too, so this answer can wait for main to hold that tab.
          ...(ORCA_LAYOUT_OWNER_IS_MAIN ? { namedByPage: true } : {}),
          ...(data.split && !browserPaneGroupId
            ? { split: browserTabSplitTarget(store, worktreeId, data.split, data.splitFromTabId) }
            : {
                targetGroupId:
                  browserPaneGroupId ??
                  (data.activate ? undefined : activeBrowserUnifiedTab?.groupId)
              }),
          // A split open asked to see the page beside the caller: show it there, keeping focus.
          ...(browserPaneGroupId ? { showInGroup: true } : {}),
          ...(data.afterTabId ? { afterTabId: data.afterTabId } : {}),
          sessionProfileId: data.sessionProfileId,
          sessionPartition: data.sessionPartition,
          // This runtime asks for desktop-rendered pages, including managed-SSH workspaces; explicit null prevents streaming another host’s page.
          browserRuntimeEnvironmentId: null,
          activate: data.activate === true
        })
        // Why: registerGuest fires with the page ID, not the workspace ID; return it so waitForTabRegistration can correlate.
        const pages = useAppStore.getState().browserPagesByWorkspace[workspace.id] ?? []
        // A layout-owner build draws the page once main's frame lands: answer the id it was opened under.
        const browserPageId =
          createdPageId ?? pages[0]?.id ?? workspace.activePageId ?? workspace.id
        acquireBrowserAutomationBootstrapLease(worktreeId, browserPageId)
        replyOnceInLayout(data.requestId, workspace.id, browserPageId)
      } catch (err) {
        window.api.ui.replyTabCreate({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab creation failed'
        })
      }
    })
  )

  unsubs.push(
    window.api.ui.onRequestTabSetProfile((data) => {
      try {
        const store = useAppStore.getState()
        const pageWorktreeId = findBrowserTabWorktreeId(store, data.browserPageId)
        if (pageWorktreeId && isBrowserWorkspaceOwnedByPairedServer(store, pageWorktreeId)) {
          window.api.ui.replyTabSetProfile({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        const owningWorkspace = Object.values(store.browserTabsByWorktree)
          .flat()
          .find((workspace) => {
            if (workspace.id === data.browserPageId) {
              return true
            }
            const pages = store.browserPagesByWorkspace[workspace.id] ?? []
            return pages.some((page) => page.id === data.browserPageId)
          })
        if (!owningWorkspace) {
          window.api.ui.replyTabSetProfile({
            requestId: data.requestId,
            error: translate(
              'auto.hooks.useIpcEvents.0e3cf53060',
              'Browser tab {{value0}} not found',
              { value0: data.browserPageId }
            )
          })
          return
        }
        store.switchBrowserTabProfile(owningWorkspace.id, data.profileId, data.sessionPartition)
        window.api.ui.replyTabSetProfile({ requestId: data.requestId })
      } catch (err) {
        window.api.ui.replyTabSetProfile({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab profile update failed'
        })
      }
    })
  )

  unsubs.push(
    window.api.ui.onRequestTabClose((data) => {
      try {
        const store = useAppStore.getState()
        const explicitTargetId = data.tabId ?? null
        const replyBrowserTabNotFound = (tabId: string): void => {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            code: 'browser_tab_not_found',
            error: translate(
              'auto.hooks.useIpcEvents.0e3cf53060',
              'Browser tab {{value0}} not found',
              { value0: tabId }
            )
          })
        }
        const closeWithReply = (worktreeId: string, workspaceId: string, pageId?: string): void =>
          closeBrowserTabWithReply({ requestId: data.requestId, worktreeId, workspaceId, pageId })
        const tabToClose =
          explicitTargetId ??
          (data.worktreeId
            ? (store.activeBrowserTabIdByWorktree?.[data.worktreeId] ?? null)
            : store.activeBrowserTabId)
        if (!tabToClose) {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            error: translate('auto.hooks.useIpcEvents.a8d2bf8e9e', 'No active browser tab to close')
          })
          return
        }
        const closeWorktreeId = findBrowserTabWorktreeId(store, tabToClose)
        if (
          closeWorktreeId &&
          isBrowserWorkspaceOwnedByPairedServer(store, closeWorktreeId) &&
          !isDesktopRenderedBrowserTab(store, tabToClose)
        ) {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        // Resolve page IDs to workspace IDs for closeBrowserTab; page-close closes the workspace only for its last page.
        const isWorkspaceId = Object.values(store.browserTabsByWorktree)
          .flat()
          .some((ws) => ws.id === tabToClose)
        if (!isWorkspaceId) {
          const owningWorkspace = Object.entries(store.browserPagesByWorkspace).find(([, pages]) =>
            pages.some((p) => p.id === tabToClose)
          )
          if (owningWorkspace) {
            const [workspaceId, pages] = owningWorkspace
            const owningWorktreeId =
              Object.entries(store.browserTabsByWorktree).find(([, tabs]) =>
                tabs.some((tab) => tab.id === workspaceId)
              )?.[0] ?? null
            if (data.worktreeId && owningWorktreeId !== data.worktreeId) {
              replyBrowserTabNotFound(tabToClose)
              return
            }
            if (owningWorktreeId) {
              closeWithReply(
                owningWorktreeId,
                workspaceId,
                pages.length > 1 ? tabToClose : undefined
              )
              return
            }
            closeAndReply(data.requestId, workspaceId, pages.length > 1 ? tabToClose : undefined)
            return
          }
        }
        const owningWorktreeId =
          Object.entries(store.browserTabsByWorktree).find(([, tabs]) =>
            tabs.some((tab) => tab.id === tabToClose)
          )?.[0] ?? null
        if (owningWorktreeId) {
          if (data.worktreeId && owningWorktreeId !== data.worktreeId) {
            replyBrowserTabNotFound(tabToClose)
            return
          }
          closeWithReply(owningWorktreeId, tabToClose)
          return
        }
        if (explicitTargetId) {
          replyBrowserTabNotFound(explicitTargetId)
          return
        }
        closeAndReply(data.requestId, tabToClose)
      } catch (err) {
        window.api.ui.replyTabClose({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab close failed'
        })
      }
    })
  )
}
