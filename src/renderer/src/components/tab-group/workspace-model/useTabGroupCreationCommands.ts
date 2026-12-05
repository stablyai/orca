import { toast } from 'sonner'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { floatingWorkspaceTabCreationCommands } from '../../floating-terminal/workspace/floating-workspace-tab-creation'
import { useAppStore } from '../../../store/index'
import { focusTerminalTabSurface } from '../../terminal-pane/input/focus/focus-terminal-tab-surface'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { createWebRuntimeSessionBrowserTab } from '../../../runtime/browser/creation/web-runtime-browser-creation'
import { createWebRuntimeSessionTerminal } from '../../../runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { isWebRuntimeSessionActive } from '../../../runtime/web-session-tabs-sync/identity/web-runtime-session-environment'
import { openTabBarEntry } from '../../tab-bar/create-entry/tab-create-entry-action'
import type { TabCreateEntryArgs } from '../../tab-bar/create-entry/tab-create-entry-action'
import { openMobileEmulatorTab } from '@/lib/simulator/launch/open-mobile-emulator-tab'
import {
  ensureSimulatorTab,
  getSimulatorTabForWorktree
} from '@/lib/simulator/tabs/ensure-simulator-tab'
import { buildDuplicatedBrowserTabOptions } from '@/lib/browser/workspace/duplicate-browser-tab-options'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { useTranslate } from '@/i18n/use-translate'
import type { TabGroupWorktreeSnapshot } from './useTabGroupItemProjections'

export function useTabGroupCreationCommands({
  groupId,
  worktreeId,
  worktreeState
}: {
  groupId: string
  worktreeId: string
  worktreeState: TabGroupWorktreeSnapshot
}) {
  const t = useTranslate()
  const createTab = useAppStore((state) => state.createTab)
  const setActiveTab = useAppStore((state) => state.setActiveTab)
  const setActiveTabType = useAppStore((state) => state.setActiveTabType)
  const createBrowserTab = useAppStore((state) => state.createBrowserTab)
  const openNewBrowserTabInActiveWorkspace = useAppStore(
    (state) => state.openNewBrowserTabInActiveWorkspace
  )
  const openNewMarkdownInActiveWorkspace = useAppStore(
    (state) => state.openNewMarkdownInActiveWorkspace
  )
  const openNewTerminalTabInActiveWorkspace = useAppStore(
    (state) => state.openNewTerminalTabInActiveWorkspace
  )

  const floating = isFloatingWorkspaceId(worktreeId)
    ? floatingWorkspaceTabCreationCommands(useAppStore.getState, groupId)
    : null

  return {
    openFileTab: floating?.openFileTab,
    newBrowserTab: () => {
      if (floating) {
        return floating.newBrowserTab()
      }
      void openNewBrowserTabInActiveWorkspace(groupId).catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    newSimulatorTab:
      !floating && worktreeState.mobileEmulatorEnabled
        ? () => {
            if (getSimulatorTabForWorktree(worktreeId)) {
              void ensureSimulatorTab(worktreeId, { surfacePane: true })
              return
            }
            void openMobileEmulatorTab(worktreeId, {
              placement: 'rightSplit',
              targetGroupId: groupId
            }).catch((error) => {
              toast.error(error instanceof Error ? error.message : String(error))
            })
          }
        : undefined,
    openEntry: async (args: TabCreateEntryArgs) => {
      await openTabBarEntry(args)
    },
    duplicateBrowserTab: (browserTabId: string, sourceUnifiedTabId: string) => {
      void (async () => {
        const state = useAppStore.getState()
        const tabs = state.browserTabsByWorktree[worktreeId] ?? []
        const source = tabs.find((t) => t.id === browserTabId)
        if (!source) {
          return
        }
        if (floating) {
          createBrowserTab(worktreeId, source.url, {
            ...buildDuplicatedBrowserTabOptions(source),
            afterTabId: sourceUnifiedTabId,
            browserRuntimeEnvironmentId: null
          })
          return
        }
        const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
        const browserAvailability = getClientCreationActionPolicy(state, worktreeId)[
          'managed-browser'
        ]
        if (browserAvailability.state !== 'enabled') {
          throw new Error(browserAvailability.reason)
        }
        if (
          browserAvailability.provider === 'paired-runtime' &&
          browserWorkspaceHasRemoteOwner(state, source.id, runtimeEnvironmentId)
        ) {
          const created = await createWebRuntimeSessionBrowserTab({
            worktreeId,
            environmentId: runtimeEnvironmentId,
            url: source.url,
            profileId: source.sessionProfileId,
            targetGroupId: groupId,
            clientAfterTabId: sourceUnifiedTabId
          })
          if (created) {
            return
          }
          throw new Error(
            t(
              'auto.components.tab.group.useTabGroupCreationCommands.duplicateBrowserTabFailed',
              'The paired runtime could not duplicate the managed browser tab.'
            )
          )
        }
        // Why no targetGroupId: a source-following duplicate joins the source's live group.
        createBrowserTab(worktreeId, source.url, {
          ...buildDuplicatedBrowserTabOptions(source),
          ...(runtimeEnvironmentId ? { browserRuntimeEnvironmentId: null } : {}),
          afterTabId: sourceUnifiedTabId
        })
      })().catch((error) => {
        toast.error(error instanceof Error ? error.message : String(error))
      })
    },
    // Why: target the owning group explicitly; the "+" menu can fire from an unfocused panel without updating global group focus.
    newFileTab: async () => {
      await (floating?.newFileTab() ?? openNewMarkdownInActiveWorkspace(groupId))
    },
    newTerminalTab: () => {
      if (floating) {
        return floating.newTerminalWithShell()
      }
      void openNewTerminalTabInActiveWorkspace(groupId)
    },
    newTerminalWithShell: (shellOverride: string) => {
      if (floating) {
        return floating.newTerminalWithShell(shellOverride)
      }
      void (async () => {
        const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
          useAppStore.getState(),
          worktreeId
        )
        const outcome = await createWebRuntimeSessionTerminal(
          {
            worktreeId,
            environmentId,
            targetGroupId: groupId,
            shell: shellOverride,
            activate: true
          },
          { userAct: true }
        )
        if (outcome.status === 'created' || isWebRuntimeSessionActive(environmentId)) {
          return
        }
        const tabId = createBrowserUuid()
        createTab(worktreeId, groupId, shellOverride, { id: tabId })
        setActiveTab(tabId)
        setActiveTabType('terminal', worktreeId)
        focusTerminalTabSurface(tabId)
      })()
    }
  }
}
