import type { AppState } from '@/store/types'
import { clearBrowserAddressBarEditSession } from '@/lib/browser/navigation/browser-address-bar-edit-session'
import { clearBrowserFindQuery } from '@/lib/browser/navigation/browser-find-session'
import { clearBrowserPageDeferredNavigation } from '@/lib/browser/navigation/browser-page-deferred-navigation'
import { clearRemoteBrowserPendingInitialOpen } from '@/lib/browser/navigation/remote-browser-initial-open'
import { clearRemoteBrowserFirstAddressFailure } from '@/lib/browser/navigation/remote-browser-failed-first-address'
import { destroyWorkspaceWebviews } from '@/store/slices/browser/cleanup/browser-webview-cleanup'
import { closeRemoteBrowserPageInOwningEnvironment } from '@/store/slices/browser/hosts/browser-remote-close'
import { useAppStore } from '@/store/index'
import {
  collectPendingClientHostedBrowserCloses,
  type PendingClientHostedBrowserClose
} from './client-hosted-browser-close-intents'
import { getBrowserWorkspaceRemoteOwnerEnvironmentIds } from '../ownership/remote-browser-tab-ownership'
import {
  planBrowserWorkspaceTabClose,
  type BrowserWorkspaceTabClosePlan,
  type BrowserWorkspaceTabCloseState
} from './browser-workspace-tab-close-plan'
import { closeWebRuntimeSessionTab } from '../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'
import { sendToServerMain } from '../../workspace-layout/commands/layout-apply-send'
import { serverLayoutApplyRoute } from '../../workspace-layout/server/server-layout-apply-routes'

/** All user close paths share runtime ownership policy here; divergent strip/menu/bulk handling once skipped pageless mirrors and left the X inert. */
export function closeBrowserWorkspaceTabOnHosts({
  state,
  worktreeId,
  workspaceId,
  visibleTabId,
  focusedEnvironmentId,
  force
}: {
  state: BrowserWorkspaceTabCloseState & Pick<AppState, 'recordClientHostedBrowserCloseIntents'>
  worktreeId: string
  workspaceId: string
  /** The tab id the host knows this mirror by. */
  visibleTabId: string
  focusedEnvironmentId: string | null | undefined
  /** Desktop pin confirmation already cleared a pinned tab for close. */
  force?: boolean
}): BrowserWorkspaceTabClosePlan {
  const plan = planBrowserWorkspaceTabClose({
    state,
    workspaceId,
    focusedEnvironmentId,
    isEnvironmentActive: isWebRuntimeSessionActive
  })
  // Every user close releases parked half-typed/submitted URLs. Staged rollback and shutdownWorktreeBrowsers bypass this funnel and rely on registry microtask/TTL/unique-ID bounds.
  for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
    clearBrowserAddressBarEditSession(page.id)
    clearBrowserFindQuery(page.id)
    clearBrowserPageDeferredNavigation(page.id)
    clearRemoteBrowserPendingInitialOpen(page.id)
    clearRemoteBrowserFirstAddressFailure(state.remoteBrowserPageHandlesByPageId[page.id])
  }
  // Capture owners before teardown drops their handles or the durable close intent loses its targets.
  const pending = collectPendingClientHostedBrowserCloses(state, {
    workspaceId,
    worktreeId,
    environmentIds: getBrowserWorkspaceRemoteOwnerEnvironmentIds(state, workspaceId)
  })
  if (plan.closesLocally) {
    // Local teardown with all owners unreachable needs durable intent: runtimes persist client-hosted pages and otherwise resurrect the dismissed tab on restart.
    state.recordClientHostedBrowserCloseIntents(pending)
    return plan
  }
  // An owner the plan skipped as unknown gets no host close; hold its close in case it is paired again.
  const asked = new Set(plan.hostEnvironmentIds)
  state.recordClientHostedBrowserCloseIntents(
    pending.filter((close) => !asked.has(close.environmentId))
  )
  void settleBrowserWorkspaceTabCloseOnHosts({
    plan,
    worktreeId,
    workspaceId,
    visibleTabId,
    pending,
    ...(force ? { force: true } : {}),
    // Capture stable actions now; settlement outlives this tab snapshot.
    recordCloseIntents: state.recordClientHostedBrowserCloseIntents
  })
  return plan
}

async function settleBrowserWorkspaceTabCloseOnHosts(args: {
  plan: BrowserWorkspaceTabClosePlan
  worktreeId: string
  workspaceId: string
  visibleTabId: string
  pending: readonly PendingClientHostedBrowserClose[]
  force?: boolean
  recordCloseIntents: (closes: readonly PendingClientHostedBrowserClose[]) => void
}): Promise<void> {
  const outcomes = await Promise.all(
    args.plan.hostEnvironmentIds.map(async (environmentId) => ({
      environmentId,
      outcome: await closeWebRuntimeSessionTab({
        worktreeId: args.worktreeId,
        tabId: args.visibleTabId,
        environmentId,
        reason: 'user',
        ...(args.force ? { force: true } : {})
      })
    }))
  )
  const unheard = new Set(
    outcomes.filter((entry) => entry.outcome === 'failed').map((entry) => entry.environmentId)
  )
  args.recordCloseIntents(args.pending.filter((close) => unheard.has(close.environmentId)))
  // Remove locally only when every owner definitively forgot the tab; any remaining owner retracts through sync, and local teardown would race it.
  if (
    !args.plan.removesVisibleTab &&
    outcomes.length > 0 &&
    outcomes.every((entry) => entry.outcome === 'unknown-tab')
  ) {
    // Capture remote handles before server closeTabs frames can remove the workspace row and bypass closeBrowserTab.
    const stateBeforeClose = useAppStore.getState()
    const remotePagesBeforeClose = (
      stateBeforeClose.browserPagesByWorkspace[args.workspaceId] ?? []
    ).flatMap((page) => {
      const handle = stateBeforeClose.remoteBrowserPageHandlesByPageId[page.id]
      return handle ? [{ worktreeId: page.worktreeId, handle }] : []
    })
    // A server without a browser backend omits persisted browser tabs from session.tabs while layout frames still hold them.
    const serverCloses = await Promise.all(
      outcomes.map(({ environmentId }) => {
        if (!environmentId) {
          return Promise.resolve({ refused: false, redraw: () => {}, stillOnServer: () => false })
        }
        const route = serverLayoutApplyRoute(environmentId, args.worktreeId)
        const serverTabId =
          route?.serverTabId(args.visibleTabId) ??
          route
            ?.serverLayout?.()
            ?.tabs.find((tab) => tab.kind === 'browser' && tab.entityId === args.workspaceId)?.id ??
          null
        if (!route || !serverTabId) {
          return Promise.resolve({ refused: false, redraw: () => {}, stillOnServer: () => false })
        }
        return new Promise<{ refused: boolean; redraw: () => void; stillOnServer: () => boolean }>(
          (resolve) => {
            sendToServerMain(
              environmentId,
              args.worktreeId,
              { type: 'closeTabs', tabIds: [serverTabId] },
              (reply) => {
                const refused = !reply?.ok || Boolean(reply.result.refused?.length)
                resolve({
                  refused,
                  redraw: route.redraw,
                  stillOnServer: () =>
                    Boolean(
                      route
                        .serverLayout?.()
                        ?.tabs.some(
                          (tab) => tab.kind === 'browser' && tab.entityId === args.workspaceId
                        )
                    )
                })
              }
            )
          }
        )
      })
    )
    const retireCapturedRemotePages = (): void => {
      for (const remotePage of remotePagesBeforeClose) {
        closeRemoteBrowserPageInOwningEnvironment(
          remotePage.worktreeId,
          remotePage.handle,
          args.recordCloseIntents
        )
      }
    }
    const blocked = serverCloses.filter((entry) => entry.refused)
    if (blocked.length > 0) {
      for (const entry of blocked) {
        entry.redraw()
      }
      // Wait for redraw()'s queued flush microtask before checking whether the server still holds the tab.
      await Promise.resolve()
      const stillPresent = (
        useAppStore.getState().browserTabsByWorktree[args.worktreeId] ?? []
      ).some((tab) => tab.id === args.workspaceId)
      if (!stillPresent && !blocked.some((entry) => entry.stillOnServer())) {
        retireCapturedRemotePages()
      }
      return
    }
    if (!tearDownBrowserWorkspaceTabLocally(args.worktreeId, args.workspaceId)) {
      retireCapturedRemotePages()
    }
  }
}

function tearDownBrowserWorkspaceTabLocally(worktreeId: string, workspaceId: string): boolean {
  const state = useAppStore.getState()
  if (!(state.browserTabsByWorktree[worktreeId] ?? []).some((tab) => tab.id === workspaceId)) {
    return false
  }
  // Close before guest teardown so MRU fallback uses announced selection, not registration order (#16306).
  state.closeBrowserTab(workspaceId)
  destroyWorkspaceWebviews(state.browserPagesByWorkspace, workspaceId)
  // Re-read after closeBrowserTab: it usually removes the mirror, and a later occupant must not be closed.
  const mirroredTab = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
    (candidate) => candidate.contentType === 'browser' && candidate.entityId === workspaceId
  )
  if (mirroredTab) {
    useAppStore.getState().closeUnifiedTab(mirroredTab.id)
  }
  return true
}
