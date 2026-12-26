import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import { openNewTerminalTabInWorkspace } from '../../../store/terminals/tabs/creation/terminal-active-workspace-creation'
import { createWebRuntimeSessionBrowserTab } from '../../../runtime/browser/creation/web-runtime-browser-creation'
import { openTabBarEntry } from '../../tab-bar/create-entry/tab-create-entry-action'
import type { TabCreateEntryArgs } from '../../tab-bar/create-entry/tab-create-entry-action'
import { openMobileEmulatorTab } from '@/lib/simulator/launch/open-mobile-emulator-tab'
import {
  ensureSimulatorTab,
  getSimulatorTabForWorktree
} from '@/lib/simulator/tabs/ensure-simulator-tab'
import {
  buildDuplicatedBrowserTabOptions,
  resolveDuplicatedRemoteBrowserProfileId
} from '@/lib/browser/workspace/duplicate-browser-tab-options'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/browser/ownership/remote-browser-tab-ownership'
import { getClientCreationActionPolicy } from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
import { useTranslate } from '@/i18n/use-translate'
import type { TabGroupWorktreeSnapshot } from './useTabGroupItemProjections'
import { appStoreActions } from '@/store/actions'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { findLonePaneSourceGroupId } from '@/store/slices/tabs/lone-pane-split-source'

export function useTabGroupCreationCommands({
  groupId,
  worktreeId,
  worktreeState
}: {
  groupId: string
  worktreeId: string
  worktreeState: Pick<TabGroupWorktreeSnapshot, 'mobileEmulatorEnabled'>
}) {
  const t = useTranslate()
  const createBrowserTab = appStoreActions.createBrowserTab
  const openNewBrowserTabInActiveWorkspace = appStoreActions.openNewBrowserTabInActiveWorkspace
  const openNewMarkdownInActiveWorkspace = appStoreActions.openNewMarkdownInActiveWorkspace

  // Why: once split, a panel's own + opens in that panel; a lone pane's + still opens beside it.
  const plusPlacement = () => ({
    placementFixed: findLonePaneSourceGroupId(useAppStore.getState(), worktreeId, groupId) === null
  })

  return {
    newBrowserTab: () => {
      void openNewBrowserTabInActiveWorkspace(groupId, undefined, plusPlacement()).catch(
        (error) => {
          toast.error(errorMessage(error))
        }
      )
    },
    newSimulatorTab: worktreeState.mobileEmulatorEnabled
      ? (options?: { chooseDevice?: boolean }) => {
          if (getSimulatorTabForWorktree(worktreeId)) {
            void ensureSimulatorTab(worktreeId, { surfacePane: true })
            return
          }
          void openMobileEmulatorTab(worktreeId, {
            ...options,
            placement: 'rightSplit',
            targetGroupId: groupId
          }).catch((error) => {
            toast.error(errorMessage(error))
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
        const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
        const browserAvailability = getClientCreationActionPolicy(state, worktreeId)[
          'managed-browser'
        ]
        if (browserAvailability.state !== 'enabled') {
          throw new Error(browserAvailability.reason)
        }
        if (
          !source.docLocation &&
          browserAvailability.provider === 'paired-runtime' &&
          browserWorkspaceHasRemoteOwner(state, source.id, runtimeEnvironmentId)
        ) {
          const created = await createWebRuntimeSessionBrowserTab({
            worktreeId,
            environmentId: runtimeEnvironmentId,
            url: source.url,
            profileId: resolveDuplicatedRemoteBrowserProfileId(state, source),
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
          ...(source.docLocation ? { docLocation: source.docLocation } : {}),
          ...(source.docLocation || runtimeEnvironmentId
            ? { browserRuntimeEnvironmentId: null }
            : {}),
          afterTabId: sourceUnifiedTabId
        })
      })().catch((error) => {
        toast.error(errorMessage(error))
      })
    },
    // Why: target the owning group explicitly; the "+" menu can fire from an unfocused panel without updating global group focus.
    newFileTab: async () => {
      await openNewMarkdownInActiveWorkspace(groupId, plusPlacement())
    },
    newTerminalTab: () => {
      void openNewTerminalTabInWorkspace(useAppStore.getState, worktreeId, groupId, plusPlacement())
    },
    newTerminalWithShell: (shellOverride: string) => {
      void openNewTerminalTabInWorkspace(useAppStore.getState, worktreeId, groupId, {
        shell: shellOverride,
        ...plusPlacement()
      })
    }
  }
}
