import { useCallback, useState } from 'react'
import type React from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'
import type { WorkspaceStatus, Worktree } from '../../../../../../shared/worktree/types'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useContextWorkspaceStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import {
  applyWorkspaceStatusShortcut,
  resolveDoneWorkspaceStatusId,
  resolveSidebarStatusShortcutTargets
} from './sidebar-workspace-status-shortcut'

export function useSidebarWorkspaceStatusKeyboard(args: {
  keybindings: KeybindingOverrides
  selectedWorktrees: readonly Worktree[]
  focusedWorktree: Worktree | null | undefined
  onMoveWorktreeToStatus: (worktreeId: string, status: WorkspaceStatus) => void
  onMoveWorktreesToStatus: (worktreeIds: readonly string[], status: WorkspaceStatus) => void
}) {
  const {
    keybindings,
    selectedWorktrees,
    focusedWorktree,
    onMoveWorktreeToStatus,
    onMoveWorktreesToStatus
  } = args
  const [pickerTargets, setPickerTargets] = useState<readonly Worktree[] | null>(null)
  const activeTargets =
    pickerTargets ?? resolveSidebarStatusShortcutTargets({ selectedWorktrees, focusedWorktree })
  const { workspaceStatuses, statusesForWorktree } = useContextWorkspaceStatuses(activeTargets)

  const handleStatusKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const platform = getShortcutPlatform()
      const matchesDone = keybindingMatchesAction('workspace.moveToDone', e, platform, keybindings)
      const matchesStatus = keybindingMatchesAction(
        'workspace.moveToStatus',
        e,
        platform,
        keybindings
      )
      if (!matchesDone && !matchesStatus) {
        return false
      }
      if (e.repeat) {
        e.preventDefault()
        e.stopPropagation()
        return true
      }
      const targets = resolveSidebarStatusShortcutTargets({ selectedWorktrees, focusedWorktree })
      if (targets.length === 0) {
        return false
      }
      e.preventDefault()
      e.stopPropagation()
      if (matchesDone) {
        const doneStatus = resolveDoneWorkspaceStatusId(workspaceStatuses)
        if (doneStatus === null) {
          setPickerTargets(targets)
          return true
        }
        applyWorkspaceStatusShortcut({
          targets,
          statusId: doneStatus,
          onMoveWorktreeToStatus,
          onMoveWorktreesToStatus
        })
        return true
      }
      setPickerTargets(targets)
      return true
    },
    [
      keybindings,
      selectedWorktrees,
      focusedWorktree,
      workspaceStatuses,
      onMoveWorktreeToStatus,
      onMoveWorktreesToStatus
    ]
  )

  const onPickerOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setPickerTargets(null)
    }
  }, [])

  const onPickerSelectStatus = useCallback(
    (statusId: WorkspaceStatus) => {
      if (!pickerTargets) {
        return
      }
      applyWorkspaceStatusShortcut({
        targets: pickerTargets,
        statusId,
        onMoveWorktreeToStatus,
        onMoveWorktreesToStatus
      })
    },
    [pickerTargets, onMoveWorktreeToStatus, onMoveWorktreesToStatus]
  )

  return {
    handleStatusKeyDown,
    statusPicker: {
      open: pickerTargets !== null && pickerTargets.length > 0,
      onOpenChange: onPickerOpenChange,
      targets: pickerTargets ?? [],
      workspaceStatuses,
      statusesForWorktree,
      onSelectStatus: onPickerSelectStatus
    }
  }
}
