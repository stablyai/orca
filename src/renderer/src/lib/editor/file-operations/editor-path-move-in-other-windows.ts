// Tabs follow a rename or move another window made: only this window holds its unsaved text.

import { useAppStore } from '@/store/index'
import { requestEditorSaveQuiesce } from '@/lib/editor/autosave/editor-autosave'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { contentRekeyOutcome } from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { beginEditorPathMove, settleEditorPathMove } from './editor-path-move-inflight'
import { isOpenFileOnMoveOwner, type EditorMoveOwner } from './open-editor-move-owner'
import { remapOpenEditorTabsForPathChange } from './remap-open-editor-tabs-for-path-change'

export type EditorPathMove = {
  operationId: string
  fromPath: string
  toPath: string
  worktreeId: string
  worktreePath: string
  owner: EditorMoveOwner
  connectionId?: string
}

type VerifyDestinations = (
  worktreePath: string,
  connectionId: string | undefined,
  fileIds: readonly string[]
) => void

type PathMoveMessage = { phase: 'started' | 'moved' | 'failed'; move: EditorPathMove }

const CHANNEL_NAME = 'orca:editor-path-moves'
/** A window that closes in the middle of its move never says how it ended. */
const UNFINISHED_MOVE_MS = 60_000

let channel: BroadcastChannel | null = null

// One channel object per window: a window does not hear its own messages.
function pathMoveChannel(): BroadcastChannel {
  channel ??= new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** This window's files at or below `path`, on the host the move runs on. */
export function openFilesOnMove(
  { owner }: Pick<EditorPathMove, 'owner'>,
  path: string
): OpenFile[] {
  const state = useAppStore.getState()
  return state.openFiles.filter(
    (file) => isPathInsideOrEqual(path, file.filePath) && isOpenFileOnMoveOwner(state, file, owner)
  )
}

/** Suppress the whole move root per scope, including files opened under a moving directory after planning. */
export function holdMovedPath(
  { operationId, fromPath, worktreeId }: EditorPathMove,
  affected: readonly OpenFile[]
): () => void {
  const scopes = new Map<string, { worktreeId: string; owner: string | null }>()
  const addScope = (wtId: string, owner: string | null): void => {
    scopes.set(`${wtId}::${owner ?? 'local'}`, { worktreeId: wtId, owner })
  }
  addScope(worktreeId, runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId))
  for (const file of affected) {
    addScope(file.worktreeId, file.runtimeEnvironmentId?.trim() || null)
  }
  const held = [...scopes].map(([key, scope]) => {
    const subOperationId = `${operationId}::${key}`
    beginEditorPathMove({
      operationId: subOperationId,
      worktreeId: scope.worktreeId,
      runtimeEnvironmentId: scope.owner,
      sourcePaths: [fromPath]
    })
    return subOperationId
  })
  return () => held.forEach(settleEditorPathMove)
}

/** Verify gated destinations proactively so dropped/coalesced watcher events cannot leave autosave blocked. */
export function verifyMovedFiles(
  { operationId, worktreePath, connectionId }: EditorPathMove,
  verify: VerifyDestinations
): void {
  const gatedTabIds = useAppStore
    .getState()
    .openFiles.filter((file) => file.pendingSelfMoveEcho?.operationId === operationId)
    .map((file) => file.id)
  if (gatedTabIds.length > 0) {
    verify(worktreePath, connectionId, gatedTabIds)
  }
}

/** Tells the other windows a move starts; the returned call tells them how it ended. */
export function announceEditorPathMove(move: EditorPathMove): (moved: boolean) => void {
  const post = (message: PathMoveMessage): void => pathMoveChannel().postMessage(message)
  post({ phase: 'started', move })
  return (moved) => post({ phase: moved ? 'moved' : 'failed', move })
}

async function moveOwnTabs(move: EditorPathMove, verify: VerifyDestinations): Promise<void> {
  const files = openFilesOnMove(move, move.fromPath)
  await Promise.allSettled(files.map(({ id }) => requestEditorSaveQuiesce({ fileId: id })))
  const rekeyed = remapOpenEditorTabsForPathChange({ ...move, moveOperationId: move.operationId })
  if (!rekeyed.ok || !(await contentRekeyOutcome(files.map(({ id }) => id)))) {
    // The text stays under the old name, which is gone from disk.
    files.forEach(({ id }) => useAppStore.getState().setExternalMutation(id, 'deleted'))
    return
  }
  // The watcher may have reported the old path gone before the message came.
  for (const { id, externalMutation } of openFilesOnMove(move, move.toPath)) {
    if (externalMutation === 'deleted' || externalMutation === 'renamed') {
      useAppStore.getState().setExternalMutation(id, null)
    }
  }
  verifyMovedFiles(move, verify)
}

/** Follows the moves other windows make until the returned call. */
export function followEditorPathMovesOfOtherWindows(verify: VerifyDestinations): () => void {
  const releases = new Map<string, () => void>()
  // One at a time: a second rename starts from where the first one left the tab.
  let last = Promise.resolve()
  const onMessage = ({ data: { phase, move } }: MessageEvent<PathMoveMessage>): void => {
    const release = (): void => releases.get(move.operationId)?.()
    if (phase === 'started') {
      const files = openFilesOnMove(move, move.fromPath)
      const letGo = holdMovedPath(move, files)
      const timer = setTimeout(release, UNFINISHED_MOVE_MS)
      releases.set(move.operationId, () => {
        clearTimeout(timer)
        releases.delete(move.operationId)
        letGo()
      })
      // Cancels autosaves already scheduled for the old path.
      files.forEach(({ id }) => void requestEditorSaveQuiesce({ fileId: id }).catch(() => {}))
    } else if (phase === 'moved') {
      last = last
        .then(() => moveOwnTabs(move, verify))
        .catch((error: unknown) => console.warn('[editor] Failed to follow a moved file:', error))
        .finally(release)
    } else {
      release()
    }
  }
  const source = pathMoveChannel()
  source.addEventListener('message', onMessage)
  return () => {
    source.removeEventListener('message', onMessage)
    releases.forEach((release) => release())
  }
}
