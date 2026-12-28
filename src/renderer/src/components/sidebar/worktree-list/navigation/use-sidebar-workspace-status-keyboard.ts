import { useCallback, useState } from 'react'
import type React from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import type { WorkspaceStatus, Worktree } from '#shared/worktree/types'
import { createKeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { DraggedWorktreeCopies } from '../drag/dragged-worktree-copies'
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
  onMoveWorktreesToStatus: (
    worktreeIds: readonly string[],
    status: WorkspaceStatus,
    draggedCopies?: DraggedWorktreeCopies
  ) => void
}) {
  const { keybindings, selectedWorktrees, focusedWorktree, onMoveWorktreesToStatus } = args
  const [pickerTargets, setPickerTargets] = useState<readonly Worktree[] | null>(null)
  const [{ readKeyDown, readKeyUp, reset: resetStatusGesture }] = useState(
    createKeyboardDoubleTapReader
  )
  const activeTargets =
    pickerTargets ?? resolveSidebarStatusShortcutTargets({ selectedWorktrees, focusedWorktree })
  const { workspaceStatuses, statusesForWorktree } = useContextWorkspaceStatuses(activeTargets)

  const handleStatusKeyDown = useCallback(
    (e: React.KeyboardEvent): boolean => {
      const platform = getShortcutPlatform()
      const detected = readKeyDown(e.nativeEvent)
      const input = detected ? { doubleTapModifier: detected.modifier } : e
      const matchesDone = keybindingMatchesAction(
        'workspace.moveToDone',
        input,
        platform,
        keybindings
      )
      const matchesStatus = keybindingMatchesAction(
        'workspace.moveToStatus',
        input,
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
          onMoveWorktreesToStatus
        })
        return true
      }
      setPickerTargets(targets)
      return true
    },
    [
      readKeyDown,
      keybindings,
      selectedWorktrees,
      focusedWorktree,
      workspaceStatuses,
      onMoveWorktreesToStatus
    ]
  )

  const handleStatusKeyUp = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget) {
        resetStatusGesture()
        return
      }
      readKeyUp(e.nativeEvent)
    },
    [readKeyUp, resetStatusGesture]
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
        onMoveWorktreesToStatus
      })
    },
    [pickerTargets, onMoveWorktreesToStatus]
  )

  return {
    handleStatusKeyDown,
    handleStatusKeyUp,
    resetStatusGesture,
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
