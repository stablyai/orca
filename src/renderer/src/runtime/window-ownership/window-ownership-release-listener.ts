import {
  flushClosingEditorBuffers,
  flushEditorFrames
} from '@/components/editor/save/flush/editor-pending-flush'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import { useAppStore } from '@/store/index'
import { getWorktreeIdFromHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  takeOwnershipHeldInput
} from './pty-ownership-release-hold'

// Bound renderer flush inside main's 1 s quiesce timeout so ownership:released still delivers heldInput.
const RENDERER_DRAFT_FLUSH_BUDGET_MS = 850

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

async function flushDraftsForWorkspaces(workspaceKeys: ReadonlySet<string>): Promise<void> {
  const state = useAppStore.getState()
  const fileIds = state.openFiles
    .filter((file) => workspaceKeys.has(file.worktreeId))
    .map((file) => file.id)
  if (fileIds.length > 0) {
    await Promise.allSettled(
      fileIds.map((fileId) => flushEditorFrames(useAppStore.getState(), fileId))
    )
    flushClosingEditorBuffers(useAppStore.getState(), fileIds)
  }
  try {
    flushNativeChatComposerDrafts()
    await nativeChatComposerDraftWritesSettled()
  } catch {
    // Don't let a draft storage failure block release completion.
  }
}

function waitWithBudget(work: Promise<unknown>, budgetMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(finish, budgetMs)
    void work.then(finish, finish)
  })
}

/**
 * Renderer side of the §4.2 quiesce handshake: hold pty:write for departing workspaces,
 * flush pending drafts and session view patches (bounded within 1 s, no prompt), then reply ownership:released.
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

    const flushWork = flushDraftsForWorkspaces(workspaceKeys)
      .catch(() => {})
      .then(() => deps.flushPendingSessionWrite().catch(() => {}))

    void waitWithBudget(flushWork, RENDERER_DRAFT_FLUSH_BUDGET_MS).finally(() => {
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
