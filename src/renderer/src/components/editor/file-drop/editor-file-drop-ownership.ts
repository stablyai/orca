import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { requireRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { captureWorktreeSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import { translate } from '@/i18n/i18n'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '../../right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import type { EditorFileDropDestination } from './editor-file-drop-destination'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

export function getEditorFileDropOperationContext(
  store: WorktreeRuntimeOwnerState,
  worktreeId: string,
  worktreePath: string | null | undefined,
  connectionId: string | undefined
): RuntimeFileOperationArgs {
  return {
    // OS drops follow the selected workspace owner rather than the focused server.
    target: requireRuntimeTargetForFileOwner(store, worktreeId, undefined),
    worktreeId,
    worktreePath,
    connectionId
  }
}

export type EditorFileDropContext = {
  readonly fileContext: RuntimeFileOperationArgs
  readonly worktreePath: string | undefined
  readonly assertCurrent?: () => void
}

export function captureEditorFileDropContext(
  worktreeId: string,
  workspaceResource = false
): EditorFileDropContext | null {
  const store = useAppStore.getState()
  const worktreePath = store.getKnownWorktreeById(worktreeId)?.path
  try {
    if (workspaceResource) {
      const guard = captureFileExplorerOperationGuard(
        worktreeId,
        getFileExplorerOperationOwner(worktreeId)
      )
      return {
        fileContext: { ...guard.route, worktreeId, worktreePath },
        worktreePath,
        assertCurrent: guard.assertCurrent
      }
    }
    const connectionId = getConnectionId(worktreeId) ?? undefined
    return {
      fileContext: {
        ...getEditorFileDropOperationContext(store, worktreeId, worktreePath, connectionId),
        ...captureWorktreeSshMutationExpectation(store, worktreeId)
      },
      worktreePath
    }
  } catch {
    return null
  }
}

function sameEditorFileDropOwner(a: EditorFileDropContext, b: EditorFileDropContext): boolean {
  const left = a.fileContext
  const right = b.fileContext
  return (
    a.worktreePath === b.worktreePath &&
    left.connectionId === right.connectionId &&
    runtimeTargetEnvironmentId(left.target) === runtimeTargetEnvironmentId(right.target) &&
    left.expectedExecutionHostId === right.expectedExecutionHostId &&
    left.expectedSshTargetId === right.expectedSshTargetId &&
    left.expectedSshConnectionGeneration === right.expectedSshConnectionGeneration
  )
}

export function showOwnerChangedError(): void {
  toast.error(
    translate(
      'auto.hooks.useGlobalFileDrop.ownerChanged',
      "Couldn't verify which host owns this workspace. Try again after it reconnects."
    )
  )
}

export function editorGroupStillExists(destination: EditorFileDropDestination): boolean {
  const { worktreeId, groupId } = destination
  return (
    !groupId ||
    !!useAppStore.getState().groupsByWorktree[worktreeId]?.some((group) => group.id === groupId)
  )
}

export function canOpenEditorFileDrop(
  captured: EditorFileDropContext,
  destination: EditorFileDropDestination
): boolean {
  if (!editorGroupStillExists(destination)) {
    return false
  }
  try {
    if (captured.assertCurrent) {
      const state = useAppStore.getState()
      const { worktreeId, groupId } = destination
      const groups = state.groupsByWorktree[worktreeId] ?? []
      if (
        state.getKnownWorktreeById(worktreeId)?.path !== captured.worktreePath ||
        (groupId && groups.find((group) => group.id === groupId)?.worktreeId !== worktreeId)
      ) {
        throw new Error('Destination changed')
      }
      captured.assertCurrent()
    } else {
      const current = captureEditorFileDropContext(destination.worktreeId)
      if (!current || !sameEditorFileDropOwner(captured, current)) {
        throw new Error('Owner changed')
      }
    }
    return true
  } catch {
    showOwnerChangedError()
    return false
  }
}
