import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '#shared/browser/runtime/browser-runtime-capabilities'
import { findSavedBrowserPage } from '../../browser/headless/serve-browser-tab-layout'
import { runtimeBrowserCommandsFactorySupportsEngineCapability } from '../../browser/installation/runtime-browser-commands-factory'
import type { ClientTabNavigation } from '../../client/navigation/client-tab-navigation'
import type { SessionTabEdits, SessionTabEditsDeps } from '../session-tab-edits-contract'
import type { ClosedTabReopenHost } from './closed-tab-reopen'

type ReopenDeps = Pick<
  SessionTabEditsDeps,
  'window' | 'catalog' | 'sessions' | 'browser' | 'layout' | 'tabs' | 'mobileTerminals'
>

/** The client that asked for a closed tab back; only its screen follows it. */
export type ReopenCaller = NonNullable<Parameters<SessionTabEdits['closedTabReopenHost']>[0]>

/** Where closed tabs are recorded from, and how each kind is made again. */
export function closedTabReopenSources(
  deps: ReopenDeps,
  clientNavigation: ClientTabNavigation,
  caller: ReopenCaller
): ClosedTabReopenHost {
  const { window, catalog, sessions, layout, tabs } = deps
  return {
    stack: tabs.closedTabs,
    resolveWorktreeId: async (selector) =>
      catalog.getExplicitSessionWorktreeIdSelector(selector) ??
      (await catalog.resolveWorkspaceSelector(selector)).id,
    layoutWorkspace: (worktreeId) => mainLayoutOf(deps, worktreeId),
    tabIdOf: (worktreeId, kind, entityId) =>
      sessions
        .getWorkspaceSessionForWorktree(worktreeId)
        ?.unifiedTabs?.[worktreeId]?.find(
          (tab) => tab.contentType === kind && tab.entityId === entityId
        )?.id ?? null,
    browserPageOf: (worktreeId, browserTabId) => {
      const row = tabs.mobileSessionTabsByWorktree
        .get(worktreeId)
        ?.tabs.find((tab) => tab.type === 'browser' && tab.browserWorkspaceId === browserTabId)
      if (row?.type !== 'browser') {
        return undefined
      }
      return {
        url: row.url,
        clientHosted: row.placement?.kind === 'client' || !!row.clientHost,
        ...(row.browserProfileId ? { profileId: row.browserProfileId } : {})
      }
    },
    applyLayoutCommand: (command) => layout.applyLayoutCommand(command),
    ...tabCreates(deps, caller),
    showToCaller: async (worktreeId, tabId) => {
      if (!caller.pairedDeviceId) {
        return
      }
      const list = await tabs.getMobileSessionTabsForWorktree(worktreeId, undefined, {
        includeAgentSenders: false
      })
      if (list.tabs.some((tab) => tab.id === tabId)) {
        clientNavigation.apply(list, tabId, 'caller', caller.pairedDeviceId)
      }
    },
    publishRows: (worktreeId) => {
      if (!window.hasAuthoritativeWindow()) {
        tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
        tabs.notifyMobileSessionTabsChanged(worktreeId)
      }
    }
  }
}

function tabCreates(
  deps: ReopenDeps,
  caller: ReopenCaller
): Pick<ClosedTabReopenHost, 'createTerminal' | 'createBrowser'> {
  const { sessions, browser, mobileTerminals } = deps
  const navigation = caller.clientKind ? { navigation: 'caller' as const } : {}
  return {
    createTerminal: async (worktreeId, { cwd, shellOverride, groupId }) => {
      const created = await mobileTerminals().createMobileSessionTerminal(`id:${worktreeId}`, {
        ...(cwd ? { cwd } : {}),
        ...(shellOverride ? { shellOverride } : {}),
        ...(groupId ? { targetGroupId: groupId } : {}),
        activate: true,
        person: caller.person,
        ...navigation,
        ...(caller.pairedDeviceId ? { clientNavigationId: caller.pairedDeviceId } : {})
      })
      return created.tab.parentTabId
    },
    createBrowser: async (worktreeId, { url, profileId, groupId, serverHosted }) => {
      // Closed tabs saved with no profile belong to built-in 'default', not a newer default pick.
      const resolvedProfileId = profileId ?? 'default'
      const restoreServer =
        serverHosted &&
        resolvedProfileId !== 'default' &&
        !caller.pairedDeviceId &&
        runtimeBrowserCommandsFactorySupportsEngineCapability(
          BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
        )
      const { browserPageId } = await browser.browserTabCreate(
        {
          url,
          worktree: `id:${worktreeId}`,
          profileId: resolvedProfileId,
          ...(restoreServer ? { placement: { kind: 'server' as const } } : {}),
          ...(groupId ? { targetGroupId: groupId } : {}),
          activate: true,
          ...navigation
        },
        caller
      )
      const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
      const saved = session && findSavedBrowserPage(session, worktreeId, browserPageId)
      if (saved) {
        return saved.tabId
      }
      // A window's tab lists the page in its record before the page's own saved row is written.
      const listed = [
        ...(mainLayoutOf(deps, worktreeId)?.browserTabs ?? []),
        ...(session?.browserTabsByWorktree?.[worktreeId] ?? [])
      ].find((tab) => tab.pageIds?.includes(browserPageId))
      return listed?.id ?? browserPageId
    }
  }
}

function mainLayoutOf(
  { sessions, layout }: ReopenDeps,
  worktreeId: string
): WorkspaceLayout | undefined {
  const hostId = sessions.findSessionHostId(worktreeId)
  return hostId
    ? layout.workspaceLayoutReads.readPartition(hostId)?.layout.workspaces[worktreeId]
    : undefined
}
