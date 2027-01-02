import { advanceBotPaletteGeneration } from '@/components/bots/sidebar/reveal-bot-sidebar-row'
import type { WorktreeJumpPaletteBotScope } from '../use-worktree-jump-palette-bot-scope'
import { skipPaletteExitAnimation } from './worktree-jump-palette-exit-animation'
import { useWorktreeJumpPaletteTaskSelection } from '../tasks/use-worktree-jump-palette-task-selection'
import type { WorktreeJumpPaletteTaskSearch } from '../tasks/use-worktree-jump-palette-task-search'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { activateBrowserPagePaletteResult } from '@/lib/browser/palette/browser-page-palette-activation'
import { activateSimulatorTabPaletteResult } from '@/lib/simulator/tabs/simulator-tab-palette-activation'
import { activateWorkspaceTabPaletteResult } from '@/lib/workspace/search/tabs/workspace-tab-palette-activation'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { queueWorkspaceActivationTerminalFocus } from '@/lib/workspace/activation/workspace-activation-terminal-focus'
import type { BrowserPaletteSearchResult } from '@/lib/browser/palette/browser-palette-search'
import type { SimulatorPaletteSearchResult } from '@/lib/simulator/search/simulator-palette-search-types'
import type { WorkspaceTabPaletteSearchResult } from '@/lib/workspace/search/tabs/workspace-tab-palette-results'
import type { CmdJActionResult, CmdJSettingsResult } from '@/components/cmd-j/palette-results'
import { getUnavailableQuickActionMessage } from '../../cmd-j/quick-action-context'
import { getSettingsTargetFromSectionId } from '../worktree-jump-palette-settings-target'
import type { Worktree } from '#shared/worktree/types'
import { errorMessage } from '#shared/errors/error-message'
import { useAppStore } from '@/store/index'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import {
  routeJumpPaletteItemToOwner,
  routeJumpWorkspaceToOwner
} from './worktree-jump-ownership-routing'
import { useWorktreeJumpProjectTargetAction } from './use-worktree-jump-project-target-action'
import { translate } from '@/i18n/i18n'
import type { PaletteItem } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'
import type { WorktreeJumpPaletteQuickActions } from '../workspaces/use-worktree-jump-palette-quick-actions'
import type { WorktreeJumpPaletteSelectionLifecycle } from './use-worktree-jump-palette-selection-lifecycle'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'

type WorktreeJumpPaletteSelectionActionsInput = WorktreeJumpPaletteStoreState &
  Pick<WorktreeJumpPaletteTaskSearch, 'taskItems'> &
  WorktreeJumpPaletteLocalState &
  Pick<WorktreeJumpPaletteQuickActions, 'buildQuickActionContext'> &
  Pick<WorktreeJumpPaletteSelectionLifecycle, 'focusFallbackSurface' | 'requestBrowserFocus'> & {
    botScope: Pick<WorktreeJumpPaletteBotScope, 'selectAction'>
  }

export function useWorktreeJumpPaletteSelectionActions({
  visible,
  taskItems,
  workspaces,
  closeModal,
  recordFeatureInteraction,
  skipRestoreFocusRef,
  liveQueryRef,
  setSelectedItemId,
  focusFallbackSurface,
  requestBrowserFocus,
  openSettingsTarget,
  openSettingsPage,
  buildQuickActionContext,
  revealSidebarRow,
  previousActiveTabTypeRef,
  previousBrowserPageIdRef,
  previousBrowserFocusTargetRef,
  previousWorktreeIdRef,
  previousFocusElementRef,
  botScope
}: WorktreeJumpPaletteSelectionActionsInput) {
  // Why: the selection moves focus itself, so closing must not restore the prior target.
  const dismissForSelection = useCallback(() => {
    skipRestoreFocusRef.current = true
    skipPaletteExitAnimation()
    closeModal()
    setSelectedItemId('')
  }, [closeModal, setSelectedItemId, skipRestoreFocusRef])
  const handleSelectWorktree = useCallback(
    (worktree: Worktree) => {
      const executionHostId = getPaletteWorktreeExecutionHostId(worktree)
      const current = useAppStore.getState().getKnownWorktreeById(worktree.id, executionHostId)
      if (!current) {
        toast.error(
          translate('auto.components.WorktreeJumpPalette.2c38630a01', 'Workspace no longer exists')
        )
        return
      }
      if (
        routeJumpWorkspaceToOwner(
          worktree.id,
          executionHostId,
          dismissForSelection,
          'cmd-j-workspace-open'
        )
      ) {
        return
      }
      const activation = activateAndRevealWorkspace(worktree.id, {
        navigationIntent: 'user-open',
        showWorkspaceList: selectActivityInboxEnabled(useAppStore.getState()),
        ...(executionHostId ? { executionHostId } : {})
      })
      if (!activation) {
        return
      }
      recordFeatureInteraction('cmd-j-workspace-open')
      dismissForSelection()
      if (!queueWorkspaceActivationTerminalFocus(worktree.id, activation)) {
        focusFallbackSurface()
      }
    },
    [dismissForSelection, focusFallbackSurface, recordFeatureInteraction]
  )
  const handleSelectBrowserPage = useCallback(
    (result: BrowserPaletteSearchResult) => {
      const activation = activateBrowserPagePaletteResult(result)
      if (activation.status === 'blocked') {
        return
      }
      if (activation.status === 'failed') {
        toast.error(
          activation.reason === 'missing-page'
            ? translate(
                'auto.components.WorktreeJumpPalette.d7d496a451',
                'Browser page no longer exists'
              )
            : translate(
                'auto.components.WorktreeJumpPalette.2c38630a01',
                'Workspace no longer exists'
              )
        )
        return
      }
      recordFeatureInteraction('cmd-j-browser-page-open')
      dismissForSelection()
      requestBrowserFocus({ pageId: activation.pageId, target: activation.focusTarget })
    },
    [dismissForSelection, recordFeatureInteraction, requestBrowserFocus]
  )
  const handleSelectSimulatorTab = useCallback(
    (result: SimulatorPaletteSearchResult) => {
      const activation = activateSimulatorTabPaletteResult(result)
      if (activation.status === 'blocked') {
        return
      }
      if (activation.status === 'failed') {
        toast.error(
          activation.reason === 'missing-tab'
            ? translate(
                'auto.components.WorktreeJumpPalette.7726ce9970',
                'Mobile emulator tab no longer exists'
              )
            : translate(
                'auto.components.WorktreeJumpPalette.2c38630a01',
                'Workspace no longer exists'
              )
        )
        return
      }
      dismissForSelection()
    },
    [dismissForSelection]
  )
  const handleSelectWorkspaceTab = useCallback(
    (result: WorkspaceTabPaletteSearchResult) => {
      const activation = activateWorkspaceTabPaletteResult(result)
      if (activation.status === 'blocked') {
        return
      }
      if (activation.status === 'failed') {
        toast.error(
          activation.reason === 'missing-worktree'
            ? translate(
                'auto.components.WorktreeJumpPalette.2c38630a01',
                'Workspace no longer exists'
              )
            : translate(
                'auto.components.WorktreeJumpPalette.workspaceTabMissing',
                'Tab no longer exists'
              )
        )
        return
      }
      dismissForSelection()
      if (isEditorTabContentType(result.contentType)) {
        // An editor takes focus only as it mounts, and this one may already be on screen.
        requestAnimationFrame(() =>
          focusFrontPane(result.worktreeId, null, { waitForContent: true })
        )
      }
    },
    [dismissForSelection]
  )
  const handleSelectSettings = useCallback(
    (result: CmdJSettingsResult) => {
      const target = getSettingsTargetFromSectionId(result.sectionId)
      if (result.targetSectionId) {
        target.sectionId = result.targetSectionId
      }
      dismissForSelection()
      openSettingsTarget(target)
      openSettingsPage()
      recordFeatureInteraction('cmd-j-settings-open')
    },
    [dismissForSelection, openSettingsPage, openSettingsTarget, recordFeatureInteraction]
  )
  const handleSelectQuickAction = useCallback(
    (action: CmdJActionResult) => {
      if (action.disabled) {
        return
      }
      if (action.sourceQuery !== undefined && liveQueryRef.current.trim() !== action.sourceQuery) {
        return
      }
      dismissForSelection()
      const context = buildQuickActionContext()
      void action
        .run(context)
        .then((result) => {
          if (result.status === 'unavailable') {
            toast.error(getUnavailableQuickActionMessage(action.title, result.reason))
            return
          }
          if (action.id === 'create-workspace') {
            recordFeatureInteraction('cmd-j-create-workspace')
            return
          }
          recordFeatureInteraction('cmd-j-quick-action')
        })
        .catch((error: unknown) => {
          if (!action.id.startsWith('plugin:')) {
            toast.error(errorMessage(error))
            return
          }
          toast.error(
            translate(
              'auto.components.WorktreeJumpPalette.pluginCommandFailed',
              'Could not run the plugin command.'
            )
          )
        })
    },
    [buildQuickActionContext, dismissForSelection, liveQueryRef, recordFeatureInteraction]
  )
  const handleSelectProjectTarget = useWorktreeJumpProjectTargetAction({
    dismissForSelection,
    focusFallbackSurface,
    previousActiveTabTypeRef,
    previousBrowserFocusTargetRef,
    previousBrowserPageIdRef,
    previousFocusElementRef,
    previousWorktreeIdRef,
    recordFeatureInteraction,
    requestBrowserFocus,
    revealSidebarRow
  })
  const handleSelectTask = useWorktreeJumpPaletteTaskSelection({
    visible,
    taskItems,
    workspaces,
    handleSelectWorktree,
    recordFeatureInteraction,
    dismissForSelection
  })
  const handleSelectItem = useCallback(
    (item: PaletteItem) => {
      // Any selection supersedes a bot reveal still waiting from an earlier one.
      advanceBotPaletteGeneration()
      if (routeJumpPaletteItemToOwner(item, dismissForSelection)) {
        return
      }
      if (item.type === 'worktree') {
        handleSelectWorktree(item.worktree)
      } else if (item.type === 'project-target') {
        handleSelectProjectTarget(item.result)
      } else if (item.type === 'browser-page') {
        handleSelectBrowserPage(item.result)
      } else if (item.type === 'simulator-tab') {
        handleSelectSimulatorTab(item.result)
      } else if (item.type === 'workspace-tab') {
        handleSelectWorkspaceTab(item.result)
      } else if (item.type === 'task') {
        handleSelectTask(item.result)
      } else if (item.type === 'settings') {
        handleSelectSettings(item.result)
      } else if (item.type === 'bot-scope-action') {
        botScope.selectAction(item.action)
      } else if (item.type === 'extra') {
        dismissForSelection()
        item.result.onSelect()
      } else {
        handleSelectQuickAction(item.result)
      }
    },
    [
      botScope,
      dismissForSelection,
      handleSelectTask,
      handleSelectBrowserPage,
      handleSelectProjectTarget,
      handleSelectQuickAction,
      handleSelectSettings,
      handleSelectSimulatorTab,
      handleSelectWorkspaceTab,
      handleSelectWorktree
    ]
  )
  return { handleSelectItem, handleSelectTask, dismissForSelection }
}
