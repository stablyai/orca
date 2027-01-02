import {
  flushClosingEditorBuffers,
  flushEditorFrames,
  hasEditorFrameFlush
} from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  editorFileWorkspaces,
  editorPlacementIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  hasLocalBytes,
  hasUnsavedEdits
} from '@/store/slices/editor/closing/edits-dropped-on-close'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { cancelPendingSimulatorPaneShutdown } from '@/lib/simulator/tabs/simulator-pane-shutdown-timers'
import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import { useAppStore } from '@/store/index'
import { getWorktreeIdFromHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  clearOwnershipReleaseHoldsForWorkspaces,
  clearPendingOwnershipHeldInputAcks,
  setOwnershipReleasePostReplyDrain,
  settleOwnershipHeldInputAck,
  takeOwnershipHeldInput
} from '@/runtime/window-ownership/pty-ownership-release-hold'
import { noteFilesGivenAway, takeBackGivenFiles } from '@/runtime/window-ownership/files-given-away'
import { releasingWorkspacesByTransferId } from '@/runtime/window-ownership/releasing-workspaces'
import type { WorkspaceIdentity } from '#shared/window-ownership/window-claims'
import { createUnsavedDiffTextHandover, isFileOnHostOf } from './unsaved-diff-text-handover'
import { handOverRemovedTexts } from './removed-window-text-handover'

// Bound renderer flush inside main's 1 s quiesce timeout so ownership:released still delivers heldInput.
const RENDERER_DRAFT_FLUSH_BUDGET_MS = 850

type ReleaseScope = {
  readonly groupIds?: readonly string[]
  readonly tabIds?: readonly string[]
}

function isGroupScopedRelease(scope: ReleaseScope): boolean {
  return (scope.groupIds?.length ?? 0) > 0 || (scope.tabIds?.length ?? 0) > 0
}

/** Unsaved PDF/plugin bytes cannot travel in the saved session; refuse handover when no view stays here. */
function hasMovingLocalBytes(
  workspaces: readonly WorkspaceIdentity[],
  scope: ReleaseScope
): boolean {
  const state = useAppStore.getState()
  const groupScoped = isGroupScopedRelease(scope)
  const { tabIdsByEntityId, tabById, workspaceByTabId } = editorPlacementIndex(
    state.unifiedTabsByWorktree
  )
  const leavesHere = (workspaceKey: string | undefined, file: OpenFile): boolean =>
    workspaces.some(
      (workspace) =>
        getWorktreeIdFromHostIdentity(workspace) === workspaceKey &&
        (workspaceKey !== file.worktreeId || isFileOnHostOf(workspace, file))
    )
  const fileLeaves = (file: OpenFile): boolean => {
    const tabs = [...(tabIdsByEntityId.get(file.id) ?? [])].flatMap((id) => tabById.get(id) ?? [])
    if (tabs.length === 0) {
      return !groupScoped && leavesHere(file.worktreeId, file)
    }
    return tabs.every(
      (tab) =>
        (!groupScoped ||
          scope.tabIds?.includes(tab.id) === true ||
          scope.groupIds?.includes(tab.groupId) === true) &&
        leavesHere(workspaceByTabId.get(tab.id), file)
    )
  }
  const openById = new Map(state.openFiles.map((file) => [file.id, file]))
  return state.openFiles.some((file) => {
    if (!hasUnsavedEdits(file) || !hasLocalBytes(state, file.id)) {
      return false
    }
    const siblings =
      state.editorBufferIdOf && state.editorBufferViews
        ? editorBufferSiblingViewIds(state, file.id)
        : [file.id]
    return siblings.every((id) => {
      const view = openById.get(id)
      return !view || fileLeaves(view)
    })
  })
}

/** Terminal tab ids of the moving groups or tabs; null when the whole workspace moves. */
function terminalTabIdsInScope(wsKey: string, scope: ReleaseScope): ReadonlySet<string> | null {
  if (!isGroupScopedRelease(scope)) {
    return null
  }
  const groupIds = new Set(scope.groupIds ?? [])
  const tabIds = new Set(scope.tabIds ?? [])
  const terminalTabIds = new Set<string>()
  for (const tab of useAppStore.getState().unifiedTabsByWorktree[wsKey] ?? []) {
    if (tab.contentType === 'terminal' && (groupIds.has(tab.groupId) || tabIds.has(tab.id))) {
      terminalTabIds.add(tab.entityId)
    }
  }
  return terminalTabIds
}

function filesOfMovingTabs(workspaces: readonly WorkspaceIdentity[], scope: ReleaseScope) {
  const { openFiles, unifiedTabsByWorktree } = useAppStore.getState()
  return workspaces.flatMap((workspace) => {
    const key = getWorktreeIdFromHostIdentity(workspace)
    const entityIds = new Set(
      (unifiedTabsByWorktree[key] ?? []).flatMap((tab) =>
        scope.tabIds?.includes(tab.id) || scope.groupIds?.includes(tab.groupId)
          ? [tab.entityId]
          : []
      )
    )
    // A preview or diff moves without the text.
    return openFiles.flatMap(({ id, worktreeId, filePath, mode }) =>
      mode === 'edit' && worktreeId === key && entityIds.has(id) ? [{ workspace, filePath }] : []
    )
  })
}

function collectPtyWorkspaceMap(
  workspaceKeys: ReadonlySet<string>,
  scope: ReleaseScope = {}
): Map<string, string> {
  const state = useAppStore.getState()
  const workspaceByPtyId = new Map<string, string>()
  for (const wsKey of workspaceKeys) {
    const inScope = terminalTabIdsInScope(wsKey, scope)
    const tabs = state.tabsByWorktree[wsKey] ?? []
    for (const tab of tabs) {
      if (inScope && !inScope.has(tab.id)) {
        continue
      }
      if (tab.ptyId) {
        workspaceByPtyId.set(tab.ptyId, wsKey)
      }
      const layout = state.terminalLayoutsByTabId[tab.id]
      if (layout?.ptyIdsByLeafId) {
        for (const ptyId of Object.values(layout.ptyIdsByLeafId)) {
          if (ptyId) {
            workspaceByPtyId.set(ptyId, wsKey)
          }
        }
      }
    }
  }
  return workspaceByPtyId
}

/**
 * Flush drafts for departing workspaces without letting a slow async lane starve the session write:
 * 1. Flush synchronous editor buffers and start the session write immediately.
 * 2. In parallel, flush any async editor frames (followed by a follow-up session write) and settle chat drafts.
 */
function flushDraftsAndSessionForWorkspaces(
  workspaceKeys: ReadonlySet<string>,
  handOverDiffTexts: () => Promise<boolean>[],
  flushPendingSessionWrite: () => Promise<void>,
  flushSessionWriteOrThrow: () => Promise<void>
): {
  readonly promise: Promise<void>
  readonly pendingLabels: () => string[]
  readonly hasFailed: () => boolean
} {
  const pending = new Set<string>()
  let failed = false
  const track = (label: string, work: Promise<unknown>): Promise<void> => {
    pending.add(label)
    return work.then(
      (result) => {
        if (result === false) {
          failed = true
        }
        pending.delete(label)
      },
      () => {
        failed = true
        pending.delete(label)
      }
    )
  }

  const state = useAppStore.getState()
  const fileIds = state.openFiles
    .filter((file) =>
      [...editorFileWorkspaces(state.unifiedTabsByWorktree, file.id, file.worktreeId)].some((key) =>
        workspaceKeys.has(key)
      )
    )
    .map((file) => file.id)
  if (fileIds.length > 0) {
    flushClosingEditorBuffers(state, fileIds)
  }
  try {
    flushNativeChatComposerDrafts()
  } catch {
    failed = true
  }

  const lanes: Promise<void>[] = [track('session-write', flushPendingSessionWrite())]

  const frameFileIds = fileIds.filter((fileId) =>
    hasEditorFrameFlush(useAppStore.getState(), fileId)
  )
  if (frameFileIds.length > 0) {
    lanes.push(
      track(
        'editor-frames',
        Promise.all(
          frameFileIds.map((fileId) => flushEditorFrames(useAppStore.getState(), fileId))
        ).then(async (results) => {
          flushClosingEditorBuffers(useAppStore.getState(), frameFileIds)
          await flushPendingSessionWrite()
          return results.every(Boolean)
        })
      )
    )
  }

  const diffTexts = handOverDiffTexts()
  if (diffTexts.length > 0) {
    const handedOver = Promise.all(diffTexts).then(async (results) => {
      // The diff no longer holds its text, so an unsaved session would lose it in the move.
      await flushSessionWriteOrThrow()
      return results.every(Boolean)
    })
    lanes.push(track('diff-texts', handedOver))
  }

  lanes.push(track('chat-drafts', nativeChatComposerDraftWritesSettled()))

  return {
    promise: Promise.allSettled(lanes).then(() => {}),
    pendingLabels: () => [...pending],
    hasFailed: () => failed
  }
}

function waitWithBudget(
  work: Promise<unknown>,
  budgetMs: number,
  onExpired: () => void
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false
    const finish = (expired: boolean): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      if (expired) {
        onExpired()
      }
      resolve(!expired)
    }
    const timer = setTimeout(() => finish(true), budgetMs)
    void work.then(
      () => finish(false),
      () => finish(false)
    )
  })
}

/**
 * Renderer side of the quiesce handshake: hold pty:write for departing workspaces,
 * flush pending drafts and session view patches (bounded within 1 s, no prompt), then reply ownership:released.
 */
export function installWindowOwnershipReleaseListener(deps: {
  readonly flushPendingSessionWrite: () => Promise<void>
  /** Rejects when the session was not saved. */
  readonly flushSessionWriteOrThrow?: () => Promise<void>
  readonly flushBudgetMs?: number
}): () => void {
  const ownership = window.api.ownership
  if (!ownership) {
    return () => {}
  }
  const budgetMs = deps.flushBudgetMs ?? RENDERER_DRAFT_FLUSH_BUDGET_MS

  const diffTexts = createUnsavedDiffTextHandover()

  setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
    ownership.replyReleased({ transferId, heldInput })
  })

  const unsubRelease = ownership.onRelease((request) => {
    if (request.unsavedTextTo !== undefined) {
      void handOverRemovedTexts(
        request.workspaces.map(getWorktreeIdFromHostIdentity),
        request.unsavedTextTo
      )
        .catch((error) => console.error('[editor] handing over unsaved edits failed', error))
        .finally(() => ownership.replyReleased({ transferId: request.transferId, heldInput: {} }))
      return
    }
    // A group release keeps the workspace here, so agent launches for it must not wait on this move.
    if (!isGroupScopedRelease(request)) {
      releasingWorkspacesByTransferId.set(request.transferId, new Set(request.workspaces))
    }
    noteFilesGivenAway(request.transferId, filesOfMovingTabs(request.workspaces, request))
    const workspaceKeys = new Set(
      request.workspaces.map((ws) => (ws.includes('|') ? getWorktreeIdFromHostIdentity(ws) : ws))
    )
    // Only the moving groups' terminals stop forwarding keys; the rest of the workspace stays live.
    const workspaceByPtyId = collectPtyWorkspaceMap(workspaceKeys, request)
    beginOwnershipReleaseHold(request.transferId, workspaceByPtyId.keys(), workspaceByPtyId)

    const {
      promise: flushWork,
      pendingLabels,
      hasFailed
    } = flushDraftsAndSessionForWorkspaces(
      workspaceKeys,
      () =>
        hasMovingLocalBytes(request.workspaces, request)
          ? []
          : diffTexts.handOver(
              request.transferId,
              request.workspaces,
              (tab) =>
                !isGroupScopedRelease(request) ||
                request.tabIds?.includes(tab.id) === true ||
                request.groupIds?.includes(tab.groupId) === true
            ),
      () => {
        void flushPureClientDesktopOverlays()
        return deps.flushPendingSessionWrite()
      },
      () => (deps.flushSessionWriteOrThrow ?? deps.flushPendingSessionWrite)()
    )

    let flushIncomplete = false
    void waitWithBudget(flushWork, budgetMs, () => {
      const stillPending = pendingLabels()
      if (stillPending.length > 0) {
        flushIncomplete = true
        console.warn(
          `[window-ownership] release flush exceeded ${budgetMs}ms budget with pending work: ${stillPending.join(', ')}`
        )
      }
    }).finally(() => {
      if (
        hasFailed() ||
        diffTexts.hasNewText(request.transferId) ||
        hasMovingLocalBytes(request.workspaces, request)
      ) {
        flushIncomplete = true
      }
      const heldInput = takeOwnershipHeldInput(request.transferId)
      ownership.replyReleased({
        transferId: request.transferId,
        heldInput,
        ...(flushIncomplete ? { flushIncomplete: true } : {})
      })
    })
  })

  const unsubAborted = ownership.onReleaseAborted(({ transferId }) => {
    releasingWorkspacesByTransferId.delete(transferId)
    takeBackGivenFiles(transferId)
    diffTexts.takeBack(transferId)
    abortOwnershipReleaseHold(transferId, (ptyId, segment) =>
      segment.ackId !== undefined
        ? window.api.pty.writeAccepted(ptyId, segment.data, segment.inputKind)
        : window.api.pty.write(ptyId, segment.data, segment.inputKind)
    )
  })

  const unsubHeldInputSettled = ownership.onHeldInputSettled?.(({ ackId, accepted }) => {
    settleOwnershipHeldInputAck(ackId, accepted)
  })

  // Clear and drain any lingering release holds when a move commits, even if removed already emptied tabs.
  const unsubMoved = ownership.onMoved?.((notice) => {
    if (notice.fromWindowKey === notice.toWindowKey) {
      return
    }
    for (const [transferId, workspaces] of releasingWorkspacesByTransferId) {
      for (const ws of notice.workspaces) {
        workspaces.delete(ws)
      }
      if (workspaces.size === 0) {
        releasingWorkspacesByTransferId.delete(transferId)
      }
    }
    const workspaceKeys = new Set(
      notice.workspaces.map((ws) => (ws.includes('|') ? getWorktreeIdFromHostIdentity(ws) : ws))
    )
    diffTexts.settle(notice.workspaces)
    for (const wsKey of workspaceKeys) {
      cancelPendingSimulatorPaneShutdown(wsKey)
    }
    clearOwnershipReleaseHoldsForWorkspaces(workspaceKeys, { drainRemaining: true })
    for (const ptyId of collectPtyWorkspaceMap(workspaceKeys).keys()) {
      clearOwnershipReleaseHoldForPty(ptyId, { drainRemaining: true })
    }
  })

  return () => {
    releasingWorkspacesByTransferId.clear()
    setOwnershipReleasePostReplyDrain(null)
    clearPendingOwnershipHeldInputAcks()
    unsubRelease()
    unsubAborted()
    unsubHeldInputSettled?.()
    unsubMoved?.()
  }
}
