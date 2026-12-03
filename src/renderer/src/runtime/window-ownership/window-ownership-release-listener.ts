import { flushPendingEditorBuffer } from '@/components/editor/save/flush/editor-pending-flush'
import { useAppStore } from '@/store/index'
import { getWorktreeIdFromHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  takeOwnershipHeldInput
} from './pty-ownership-release-hold'

function collectPtyIdsForWorkspaces(workspaceKeys: ReadonlySet<string>): Set<string> {
  const state = useAppStore.getState()
  const ptyIds = new Set<string>()
  for (const wsKey of workspaceKeys) {
    const tabs = state.tabsByWorktree[wsKey] ?? []
    for (const tab of tabs) {
      if (tab.ptyId) {
        ptyIds.add(tab.ptyId)
      }
      const layout = state.terminalLayoutsByTabId[tab.id]
      if (layout?.ptyIdsByLeafId) {
        for (const ptyId of Object.values(layout.ptyIdsByLeafId)) {
          if (ptyId) {
            ptyIds.add(ptyId)
          }
        }
      }
    }
  }
  return ptyIds
}

function flushDirtyEditorDraftsForWorkspaces(workspaceKeys: ReadonlySet<string>): void {
  const state = useAppStore.getState()
  for (const file of state.openFiles) {
    if (file.isDirty && workspaceKeys.has(file.worktreeId)) {
      try {
        flushPendingEditorBuffer(state, file.id)
      } catch {
        // Don't let one editor buffer prevent release completion.
      }
    }
  }
}

/**
 * Renderer side of the §4.2 quiesce handshake: hold pty:write for departing workspaces,
 * flush pending drafts and session view patches, then reply ownership:released with heldInput.
 */
export function installWindowOwnershipReleaseListener(deps: {
  readonly flushPendingSessionWrite: () => Promise<void>
}): () => void {
  const ownership = window.api.ownership
  if (!ownership) {
    return () => {}
  }

  const unsubRelease = ownership.onRelease((request) => {
    const workspaceKeys = new Set(
      request.workspaces.map((ws) => (ws.includes('|') ? getWorktreeIdFromHostIdentity(ws) : ws))
    )
    const ptyIds = collectPtyIdsForWorkspaces(workspaceKeys)
    beginOwnershipReleaseHold(request.transferId, ptyIds)
    flushDirtyEditorDraftsForWorkspaces(workspaceKeys)

    void deps
      .flushPendingSessionWrite()
      .catch(() => {})
      .finally(() => {
        const heldInput = takeOwnershipHeldInput(request.transferId)
        ownership.replyReleased({ transferId: request.transferId, heldInput })
      })
  })

  const unsubAborted = ownership.onReleaseAborted(({ transferId }) => {
    abortOwnershipReleaseHold(transferId, (ptyId, data) => {
      window.api.pty.write(ptyId, data, 'driving')
    })
  })

  // Clear any lingering release holds when a move commits, even if pty:detached was skipped (F5).
  const unsubMoved = ownership.onMoved?.((notice) => {
    if (notice.fromWindowKey === notice.toWindowKey) {
      return
    }
    const workspaceKeys = new Set(
      notice.workspaces.map((ws) => (ws.includes('|') ? getWorktreeIdFromHostIdentity(ws) : ws))
    )
    for (const ptyId of collectPtyIdsForWorkspaces(workspaceKeys)) {
      clearOwnershipReleaseHoldForPty(ptyId)
    }
  })

  return () => {
    unsubRelease()
    unsubAborted()
    unsubMoved?.()
  }
}
