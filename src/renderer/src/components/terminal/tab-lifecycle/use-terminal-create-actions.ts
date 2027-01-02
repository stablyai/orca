import { useCallback } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import { duplicateTerminalTabInWorkspace } from '@/lib/workspace/tabs/duplicate-terminal-tab'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import { createWebRuntimeSessionBrowserTab } from '@/runtime/browser/creation/web-runtime-browser-creation'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { openMobileEmulatorTab } from '@/lib/simulator/launch/open-mobile-emulator-tab'
import { persistAgentLaunchTabOrder } from '@/lib/agent-session/launch/pane/launch-agent-tab-order'
import {
  buildDuplicatedBrowserTabOptions,
  resolveDuplicatedRemoteBrowserProfileId
} from '@/lib/browser/workspace/duplicate-browser-tab-options'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { openTabBarEntry } from '../../tab-bar/create-entry/tab-create-entry-action'
import type { TabCreateEntryArgs } from '../../tab-bar/create-entry/tab-create-entry-action'
import { translate } from '@/i18n/i18n'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { getActiveWorktreeRuntimeEnvironmentId } from '../workbench/terminal-workspace-model'
import type { TerminalColdActivationController } from '../workspace-mounting/terminal-cold-activation'
import type { TabSplitDirection } from '@/store/slices/tabs/tabs-slice-contract'

export function useTerminalCreateActions(controller: TerminalColdActivationController) {
  const {
    activeWorktreeId,
    createBrowserTab,
    createTab,
    openNewBrowserTabInActiveWorkspace,
    openNewMarkdownInActiveWorkspace,
    openNewTerminalTabInActiveWorkspace,
    setActiveTabType
  } = controller
  const handleNewTab = useCallback(
    (shellOverride?: string) => {
      if (!activeWorktreeId) {
        return
      }
      const memberReason = workspaceMemberReason(useAppStore.getState(), activeWorktreeId)
      if (memberReason) {
        return void toast.error(memberReason)
      }
      const targetGroupId =
        useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
        useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (isWebRuntimeSessionActive(runtimeEnvironmentId)) {
        void createWebRuntimeSessionTerminal(
          {
            worktreeId: activeWorktreeId,
            environmentId: runtimeEnvironmentId,
            targetGroupId,
            shell: shellOverride,
            activate: true
          },
          { userAct: true }
        )
        return
      }
      if (!shellOverride && targetGroupId) {
        void openNewTerminalTabInActiveWorkspace(targetGroupId)
        return
      }
      const tabId = createBrowserUuid()
      createTab(activeWorktreeId, undefined, shellOverride, { id: tabId })
      if (
        !(useAppStore.getState().tabsByWorktree[activeWorktreeId] ?? []).some(
          (tab) => tab.id === tabId
        )
      ) {
        return
      }
      setActiveTabType('terminal', activeWorktreeId)
      persistAgentLaunchTabOrder(activeWorktreeId, tabId)
      focusTerminalTabSurface(tabId)
    },
    [activeWorktreeId, createTab, openNewTerminalTabInActiveWorkspace, setActiveTabType]
  )

  const handleNewSimulatorTab = useCallback(
    (options?: { chooseDevice?: boolean }) => {
      if (!activeWorktreeId) {
        return
      }
      const targetGroupId =
        useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
        useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
      void openMobileEmulatorTab(activeWorktreeId, {
        ...options,
        placement: 'rightSplit',
        targetGroupId: targetGroupId ?? undefined
      }).catch(showClientCreationActionError)
    },
    [activeWorktreeId]
  )

  const openNewBrowserTab = useCallback(
    (splitDirection?: TabSplitDirection) => {
      if (!activeWorktreeId) {
        return
      }
      const targetGroupId =
        useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
        useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
      if (targetGroupId) {
        void openNewBrowserTabInActiveWorkspace(targetGroupId, splitDirection).catch(
          showClientCreationActionError
        )
        return
      }
      const state = useAppStore.getState()
      const browserAvailability = getClientCreationActionPolicy(state, activeWorktreeId)[
        'managed-browser'
      ]
      if (browserAvailability.state !== 'enabled') {
        toast.error(browserAvailability.reason)
        return
      }
      const defaultUrl = state.browserDefaultUrl ?? 'about:blank'
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      if (browserAvailability.provider === 'paired-runtime' && runtimeEnvironmentId) {
        void createWebRuntimeSessionBrowserTab({
          worktreeId: activeWorktreeId,
          environmentId: runtimeEnvironmentId,
          url: defaultUrl
        }).catch(showClientCreationActionError)
        return
      }
      createBrowserTab(activeWorktreeId, defaultUrl, {
        title: translate('auto.components.Terminal.37da0d736f', 'New Browser Tab'),
        focusAddressBar: true,
        ...(runtimeEnvironmentId ? { browserRuntimeEnvironmentId: null } : {})
      })
    },
    [activeWorktreeId, createBrowserTab, openNewBrowserTabInActiveWorkspace]
  )
  // Why wrappers: menus pass their select event as the first argument.
  const handleNewBrowserTab = useCallback(() => {
    openNewBrowserTab()
  }, [openNewBrowserTab])
  const handleNewBrowserTabSplitRight = useCallback(() => {
    openNewBrowserTab('right')
  }, [openNewBrowserTab])

  const handleOpenEntry = useCallback(async (args: TabCreateEntryArgs) => {
    await openTabBarEntry(args)
  }, [])

  const handleDuplicateBrowserTab = useCallback(
    (browserTabId: string, sourceUnifiedTabId: string) => {
      if (!activeWorktreeId) {
        return
      }
      const state = useAppStore.getState()
      const tabs = state.browserTabsByWorktree[activeWorktreeId] ?? []
      const source = tabs.find((tab) => tab.id === browserTabId)
      if (!source) {
        return
      }
      const runtimeEnvironmentId = getActiveWorktreeRuntimeEnvironmentId(activeWorktreeId)
      const browserAvailability = getClientCreationActionPolicy(state, activeWorktreeId)[
        'managed-browser'
      ]
      if (browserAvailability.state !== 'enabled') {
        toast.error(browserAvailability.reason)
        return
      }
      if (
        browserAvailability.provider === 'paired-runtime' &&
        runtimeEnvironmentId &&
        browserWorkspaceHasRemoteOwner(state, source.id, runtimeEnvironmentId)
      ) {
        void createWebRuntimeSessionBrowserTab({
          worktreeId: activeWorktreeId,
          environmentId: runtimeEnvironmentId,
          url: source.url,
          profileId: resolveDuplicatedRemoteBrowserProfileId(state, source),
          clientAfterTabId: sourceUnifiedTabId
        }).catch(showClientCreationActionError)
        return
      }
      try {
        createBrowserTab(activeWorktreeId, source.url, {
          ...buildDuplicatedBrowserTabOptions(source),
          ...(runtimeEnvironmentId ? { browserRuntimeEnvironmentId: null } : {}),
          afterTabId: sourceUnifiedTabId
        })
      } catch (error) {
        showClientCreationActionError(error)
      }
    },
    [activeWorktreeId, createBrowserTab]
  )

  const handleDuplicateTab = useCallback(
    (unifiedTabId: string) => {
      if (!activeWorktreeId) {
        return
      }
      void duplicateTerminalTabInWorkspace(
        useAppStore.getState,
        activeWorktreeId,
        unifiedTabId
      ).catch(showClientCreationActionError)
    },
    [activeWorktreeId]
  )

  const handleNewFile = useCallback(async () => {
    if (!activeWorktreeId) {
      return
    }
    const targetGroupId =
      useAppStore.getState().activeGroupIdByWorktree[activeWorktreeId] ??
      useAppStore.getState().groupsByWorktree[activeWorktreeId]?.[0]?.id
    if (!targetGroupId) {
      return
    }
    await openNewMarkdownInActiveWorkspace(targetGroupId)
  }, [activeWorktreeId, openNewMarkdownInActiveWorkspace])

  return {
    handleNewTab,
    handleNewSimulatorTab,
    handleNewBrowserTab,
    handleNewBrowserTabSplitRight,
    handleOpenEntry,
    handleDuplicateBrowserTab,
    handleDuplicateTab,
    handleNewFile
  }
}

export type TerminalCreateController = TerminalColdActivationController &
  ReturnType<typeof useTerminalCreateActions>
