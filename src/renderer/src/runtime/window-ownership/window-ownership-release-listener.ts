import {
  flushClosingEditorBuffers,
  flushEditorFrames,
  hasEditorFrameFlush
} from '@/components/editor/save/flush/editor-pending-flush'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import { cancelPendingSimulatorPaneShutdown } from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'
import { useAppStore } from '@/store/index'
import { setTabWindowReturning } from '@/lib/workspace/ownership/pending-tab-group-moves'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import { getWorktreeIdFromHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  clearOwnershipReleaseHoldsForWorkspaces,
  clearPendingOwnershipHeldInputAcks,
  setOwnershipReleasePostReplyDrain,
  settleOwnershipHeldInputAck,
  takeOwnershipHeldInput
} from './pty-ownership-release-hold'

// Bound renderer flush inside main's 1 s quiesce timeout so ownership:released still delivers heldInput.
export const RENDERER_DRAFT_FLUSH_BUDGET_MS = 850

const releasingWorkspacesByTransferId = new Map<string, Set<WorkspaceIdentity>>()

export function isWorkspaceReleasingInThisWindow(workspace: WorkspaceIdentity): boolean {
  for (const workspaces of releasingWorkspacesByTransferId.values()) {
    if (workspaces.has(workspace)) {
      return true
    }
  }
  return false
}

type ReleaseScope = {
  readonly groupIds?: readonly string[]
  readonly tabIds?: readonly string[]
}

function isGroupScopedRelease(scope: ReleaseScope): boolean {
  return (scope.groupIds?.length ?? 0) > 0 || (scope.tabIds?.length ?? 0) > 0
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
 * Flush drafts for departing workspaces without letting a slow async lane starve the session write (F2):
 * 1. Flush synchronous editor buffers and start the session write immediately.
 * 2. In parallel, flush any async editor frames (followed by a follow-up session write) and settle chat drafts.
 */
function flushDraftsAndSessionForWorkspaces(
  workspaceKeys: ReadonlySet<string>,
  flushPendingSessionWrite: () => Promise<void>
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
    .filter((file) => workspaceKeys.has(file.worktreeId))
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
 * Renderer side of the §4.2 quiesce handshake: hold pty:write for departing workspaces,
 * flush pending drafts and session view patches (bounded within 1 s, no prompt), then reply ownership:released.
 */
export function installWindowOwnershipReleaseListener(deps: {
  readonly flushPendingSessionWrite: () => Promise<void>
  readonly flushBudgetMs?: number
}): () => void {
  const ownership = window.api.ownership
  if (!ownership) {
    return () => {}
  }
  const budgetMs = deps.flushBudgetMs ?? RENDERER_DRAFT_FLUSH_BUDGET_MS

  setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
    ownership.replyReleased({ transferId, heldInput })
  })

  let returningId: string | undefined
  const unsubRelease = ownership.onRelease((request) => {
    const workspaceKeys = new Set(
      request.workspaces.map((ws) => (ws.includes('|') ? getWorktreeIdFromHostIdentity(ws) : ws))
    )
    if (request.returningTabWindow) {
      const { unifiedTabsByWorktree } = useAppStore.getState()
      const moving = new Set(request.tabIds)
      for (const key of workspaceKeys) {
        if (
          unifiedTabsByWorktree[key]?.some(
            (tab) => tab.contentType === 'plugin-panel' && !moving.has(tab.id)
          )
        ) {
          ownership.replyReleased({
            transferId: request.transferId,
            heldInput: {},
            unclaimedPanel: true
          })
          return
        }
      }
      returningId = request.transferId
      setTabWindowReturning(true)
    }
    // A group release keeps the workspace here, so agent launches for it must not wait on this move.
    if (!isGroupScopedRelease(request)) {
      releasingWorkspacesByTransferId.set(request.transferId, new Set(request.workspaces))
    }
    // Only the moving groups' terminals stop forwarding keys; the rest of the workspace stays live.
    const workspaceByPtyId = collectPtyWorkspaceMap(workspaceKeys, request)
    beginOwnershipReleaseHold(request.transferId, workspaceByPtyId.keys(), workspaceByPtyId)

    const {
      promise: flushWork,
      pendingLabels,
      hasFailed
    } = flushDraftsAndSessionForWorkspaces(workspaceKeys, deps.flushPendingSessionWrite)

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
      if (hasFailed()) {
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
    if (transferId === returningId) {
      setTabWindowReturning(false)
      returningId = undefined
    }
    releasingWorkspacesByTransferId.delete(transferId)
    abortOwnershipReleaseHold(transferId, (ptyId, segment) =>
      segment.ackId !== undefined
        ? window.api.pty.writeAccepted(ptyId, segment.data, segment.inputKind)
        : window.api.pty.write(ptyId, segment.data, segment.inputKind)
    )
  })

  const unsubHeldInputSettled = ownership.onHeldInputSettled?.(({ ackId, accepted }) => {
    settleOwnershipHeldInputAck(ackId, accepted)
  })

  // Clear and drain any lingering release holds when a move commits, even if removed already emptied tabs (R1).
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
    for (const wsKey of workspaceKeys) {
      cancelPendingSimulatorPaneShutdown(wsKey)
    }
    clearOwnershipReleaseHoldsForWorkspaces(workspaceKeys, { drainRemaining: true })
    for (const ptyId of collectPtyWorkspaceMap(workspaceKeys).keys()) {
      clearOwnershipReleaseHoldForPty(ptyId, { drainRemaining: true })
    }
  })

  return () => {
    if (returningId) {
      setTabWindowReturning(false)
    }
    releasingWorkspacesByTransferId.clear()
    setOwnershipReleasePostReplyDrain(null)
    clearPendingOwnershipHeldInputAcks()
    unsubRelease()
    unsubAborted()
    unsubHeldInputSettled?.()
    unsubMoved?.()
  }
}
