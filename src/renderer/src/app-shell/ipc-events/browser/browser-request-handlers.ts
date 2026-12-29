import { translate } from '@/i18n/i18n'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { planNewBrowserTabProfile } from '@/store/slices/browser/profiles/browser-new-tab-profile'
import type { IpcEventPayload } from '@/hooks/ipc-events/lazy-event-bridge'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { browserCreatePageNaming, replyOnceInLayout } from './browser-tab-layout-replies'
import { useAppStore } from '@/store/index'
import { acquireBrowserAutomationBootstrapLease } from './browser-automation-bootstrap-lease'
import {
  browserTabSplitTarget,
  existingBrowserPaneGroupId,
  splitCallerWorktreeId
} from './browser-tab-split-placement'
import {
  findBrowserTabWorktreeId,
  isBrowserWorkspaceOwnedByPairedServer,
  resolveRemoteCliBrowserWorkspace
} from './browser-request-workspace-owner'
import {
  assertThisDeviceTarget,
  thisDeviceTargetForSelector
} from './browser-tab-on-this-device-target'
import { createClientHostedTabBesideBrowserPage } from '@/lib/browser/palette/open-client-hosted-link-beside-page'

function pairedServerWorkspaceError(): string {
  return translate(
    'browser.request.pairedServerWorkspace',
    "This workspace runs on a paired server. Use that server's browser tabs."
  )
}

function pairedServerWorkspaceCreateError(): string {
  return translate(
    'browser.request.pairedServerWorkspaceCreate',
    "This workspace runs on a paired server. Use that server's browser tabs, or pass --on-this-device to open the page on this computer's network."
  )
}

function floatingWorkspaceDisabledError(): string {
  return translate(
    'browser.request.floatingWorkspaceDisabled',
    'Floating Workspace is disabled on this desktop.'
  )
}

type UiApi = Window['api']['ui']

export function answerRemoteCliBrowserScope(
  data: IpcEventPayload<UiApi['onRequestRemoteCliBrowserScope']>
): void {
  let workspaceId: string | null = null
  try {
    workspaceId = resolveRemoteCliBrowserWorkspace(useAppStore.getState(), data)
  } catch {
    // Why: an owner this window cannot prove is a refusal, never a pass.
    workspaceId = null
  }
  window.api.ui.replyRemoteCliBrowserScope({ requestId: data.requestId, workspaceId })
}

export function createRequestedBrowserTab(
  data: IpcEventPayload<UiApi['onRequestTabCreate']>,
  /** The active workspace when the request arrived. */
  requestedFromWorktreeId: string | null
): void {
  if (data.clientHostedSourcePageId) {
    void createClientHostedTabBesideBrowserPage({
      sourcePageId: data.clientHostedSourcePageId,
      url: data.url,
      activate: data.activate === true,
      placementPreference: 'client'
    }).then(
      ({ browserPageId, worktreeId }) => {
        acquireBrowserAutomationBootstrapLease(worktreeId, browserPageId)
        window.api.ui.replyTabCreate({ requestId: data.requestId, browserPageId })
      },
      (err: unknown) =>
        window.api.ui.replyTabCreate({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab creation failed'
        })
    )
    return
  }
  try {
    const store = useAppStore.getState()
    const isKnownWorkspace = (id: string): boolean =>
      store.getKnownWorktreeById(id) !== undefined ||
      (isFloatingWorkspaceId(id) && store.settings?.floatingTerminalEnabled === true)
    const activeWorktreeId =
      requestedFromWorktreeId && isKnownWorkspace(requestedFromWorktreeId)
        ? requestedFromWorktreeId
        : store.activeWorktreeId
    // Why the fallback last: an extension's tab goes where its profile was last used only when
    // nothing is active, and only to a workspace this window still knows.
    const fallbackWorktreeId =
      data.fallbackWorktreeId && isKnownWorkspace(data.fallbackWorktreeId)
        ? data.fallbackWorktreeId
        : null
    const named = data.thisDeviceSelector
      ? thisDeviceTargetForSelector(store, data.thisDeviceSelector, data.worktreeId)
      : undefined
    const worktreeId =
      named?.worktreeId ??
      data.worktreeId ??
      (data.split ? splitCallerWorktreeId(store, data.splitFromTabId) : undefined) ??
      activeWorktreeId ??
      fallbackWorktreeId
    if (!worktreeId) {
      window.api.ui.replyTabCreate({
        requestId: data.requestId,
        error: translate('auto.hooks.useIpcEvents.f000b2ff76', 'No active worktree')
      })
      return
    }
    const onThisDevice = data.onThisDevice
      ? assertThisDeviceTarget(store, named ?? { worktreeId })
      : undefined
    // Why only the fallback: main resolved an explicit id against its own catalog already.
    if (
      !onThisDevice &&
      !data.worktreeId &&
      isBrowserWorkspaceOwnedByPairedServer(store, worktreeId)
    ) {
      window.api.ui.replyTabCreate({
        requestId: data.requestId,
        error: pairedServerWorkspaceCreateError()
      })
      return
    }
    // FloatingTerminalPanel stays unmounted while disabled, so a floating tab created here could never register.
    if (isFloatingWorkspaceId(worktreeId) && store.settings?.floatingTerminalEnabled !== true) {
      window.api.ui.replyTabCreate({
        requestId: data.requestId,
        error: floatingWorkspaceDisabledError()
      })
      return
    }
    // A paired desktop's page joins the tab it named (main sends one only with the switch on).
    if (data.browserTabId) {
      const joinedTab = (store.browserTabsByWorktree[worktreeId] ?? []).find(
        (tab) => tab.id === data.browserTabId
      )
      if (!joinedTab) {
        // Refused before any page starts; the catch answers with the code.
        throw new Error('browser_tab_not_found')
      }
      const joinedPage = store.createBrowserPage(joinedTab.id, data.url, {
        title: data.url,
        ...(data.browserPageId ? { browserPageId: data.browserPageId } : {}),
        browserRuntimeEnvironmentId: null,
        activate: data.activate === true
      })
      if (joinedPage) {
        acquireBrowserAutomationBootstrapLease(worktreeId, joinedPage.id)
        replyOnceInLayout(data.requestId, joinedPage.id, joinedPage.id)
        return
      }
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

    const requestedGroupId =
      data.targetGroupId &&
      (store.groupsByWorktree[worktreeId] ?? []).some((group) => group.id === data.targetGroupId)
        ? data.targetGroupId
        : undefined

    const naming = browserCreatePageNaming(data.browserPageId)
    let sessionProfileId = data.sessionProfileId
    let sessionPartition = data.sessionPartition
    if (sessionProfileId === undefined && data.hostDefaultProfileId !== undefined) {
      const plan = planNewBrowserTabProfile(store, worktreeId, LOCAL_EXECUTION_HOST_ID)
      if (plan.kind === 'profile' && !plan.fromRepoPick) {
        sessionProfileId = data.hostDefaultProfileId
        sessionPartition ??= data.hostDefaultPartition
      }
    }
    // Foreground explicit user opens; agent/automation/paired-device background opens stay in the browser group without moving this host’s view.
    const workspace = store.createBrowserTab(worktreeId, data.url, {
      title: data.url,
      browserPageId: naming.browserPageId,
      ...(naming.namedByPage ? { namedByPage: true } : {}),
      ...(data.split && !browserPaneGroupId
        ? { split: browserTabSplitTarget(store, worktreeId, data.split, data.splitFromTabId) }
        : {
            targetGroupId:
              browserPaneGroupId ??
              requestedGroupId ??
              (data.activate ? undefined : activeBrowserUnifiedTab?.groupId)
          }),
      // A split open asked to see the page beside the caller: show it there, keeping focus.
      ...(browserPaneGroupId ? { showInGroup: true } : {}),
      ...(data.afterTabId ? { afterTabId: data.afterTabId } : {}),
      ...(onThisDevice?.executionHostId ? { executionHostId: onThisDevice.executionHostId } : {}),
      sessionProfileId,
      sessionPartition,
      // This runtime asks for desktop-rendered pages, including managed-SSH workspaces; explicit null prevents streaming another host’s page.
      browserRuntimeEnvironmentId: null,
      activate: data.activate === true
    })
    // Why: registerGuest fires with the page ID, not the workspace ID; return it so waitForTabRegistration can correlate.
    const pages = useAppStore.getState().browserPagesByWorkspace[workspace.id] ?? []
    // The page is drawn once main's frame lands: answer the id it was opened under.
    const browserPageId =
      naming.browserPageId ?? pages[0]?.id ?? workspace.activePageId ?? workspace.id
    acquireBrowserAutomationBootstrapLease(worktreeId, browserPageId)

    replyOnceInLayout(data.requestId, workspace.id, browserPageId)
  } catch (err) {
    window.api.ui.replyTabCreate({
      requestId: data.requestId,
      error: err instanceof Error ? err.message : 'Tab creation failed'
    })
  }
}

export function setRequestedBrowserTabProfile(
  data: IpcEventPayload<UiApi['onRequestTabSetProfile']>
): void {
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
        error: translate('auto.hooks.useIpcEvents.0e3cf53060', 'Browser tab {{value0}} not found', {
          value0: data.browserPageId
        })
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
}

export { handleBrowserTabCloseRequest } from './browser-tab-close-request'
