// Tabs follow a rename or move another window made: only this window holds its unsaved text.

import { useAppStore } from '@/store/index'
import { requestEditorSaveQuiesce } from '@/lib/editor/autosave/editor-autosave'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { contentRekeyOutcome } from '@/runtime/workspace-layout/intents/layout-owner-content-rekeys'
import { placementsRenamedHere } from '@/store/slices/editor/tabs/editor-file-rename-through-layout-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorFilePlacement } from '@/store/slices/editor/types/open-file-path-rekey'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { errorMessage } from '#shared/errors/error-message'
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

type PathMoveMessage =
  | { phase: 'started' | 'moved' | 'failed'; move: EditorPathMove }
  | { phase: 'held'; operationId: string; windowKey: string; renames: EditorFilePlacement[] }
  | { phase: 'refused'; operationId: string; error: string }

const CHANNEL_NAME = 'orca:editor-path-moves'
/** A window that closes in the middle of its move never says how it ended. */
const UNFINISHED_MOVE_MS = 60_000
/** Only a window that hangs or closes never answers; the move is then refused. */
const HELD_ANSWER_MS = 10_000

let channel: BroadcastChannel | null = null

// One channel object per window: a window does not hear its own messages.
function pathMoveChannel(): BroadcastChannel {
  channel ??= new BroadcastChannel(CHANNEL_NAME)
  return channel
}

function post(message: PathMoveMessage): void {
  pathMoveChannel().postMessage(message)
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

async function otherWindowsShowing({ fromPath }: EditorPathMove): Promise<string[]> {
  const tabs = (await window.api.ownership?.listOtherWindowTabs?.()) ?? []
  return tabs
    .filter(
      ({ isWindowOpen, filePath }) =>
        isWindowOpen && filePath && isPathInsideOrEqual(fromPath, filePath)
    )
    .map((tab) => tab.windowKey)
}

/** Tells the other windows a move starts; resolves once those that show its files write no more to the old path.
 *  Returns what those windows rename themselves, or null when one did not answer or could not be looked up.
 *  Rejects when one could not finish its write. */
export async function holdMoveInOtherWindows(
  move: EditorPathMove
): Promise<EditorFilePlacement[] | null> {
  const source = pathMoveChannel()
  const held = new Map<string, EditorFilePlacement[]>()
  const answered = Promise.withResolvers<void>()
  let waitingFor: readonly string[] | undefined
  let refusal: Error | undefined
  const allHeld = (): boolean => waitingFor?.every((windowKey) => held.has(windowKey)) ?? false
  const check = (): void => {
    if (refusal || allHeld()) {
      answered.resolve()
    }
  }
  const onMessage = ({ data }: MessageEvent<PathMoveMessage>): void => {
    if (data.phase === 'held' && data.operationId === move.operationId) {
      held.set(data.windowKey, data.renames)
    } else if (data.phase === 'refused' && data.operationId === move.operationId) {
      refusal = new Error(data.error)
    }
    check()
  }
  source.addEventListener('message', onMessage)
  const timer = setTimeout(answered.resolve, HELD_ANSWER_MS)
  try {
    post({ phase: 'started', move })
    void otherWindowsShowing(move).then((windowKeys) => {
      waitingFor = windowKeys
      check()
    }, answered.resolve)
    await answered.promise
    if (refusal) {
      throw refusal
    }
    return allHeld() ? [...held.values()].flat() : null
  } finally {
    clearTimeout(timer)
    source.removeEventListener('message', onMessage)
  }
}

/** Tells the other windows how the move ended. */
export function endMoveInOtherWindows(move: EditorPathMove, moved: boolean): void {
  post({ phase: moved ? 'moved' : 'failed', move })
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
  const onMessage = ({ data }: MessageEvent<PathMoveMessage>): void => {
    if (data.phase === 'held' || data.phase === 'refused') {
      return
    }
    const { phase, move } = data
    const release = (): void => releases.get(move.operationId)?.()
    if (phase === 'started') {
      const files = openFilesOnMove(move, move.fromPath)
      const letGo = holdMovedPath(move, files)
      const timer = setTimeout(release, UNFINISHED_MOVE_MS)
      // Holds autosaves for the old path and waits for one under way; the release schedules them again.
      const quiesced = Promise.allSettled(
        files.map(({ id }) => requestEditorSaveQuiesce({ fileId: id, hold: true }))
      )
      releases.set(move.operationId, () => {
        clearTimeout(timer)
        releases.delete(move.operationId)
        letGo()
        void quiesced.then((holds) =>
          holds.forEach((hold) => hold.status === 'fulfilled' && hold.value())
        )
      })
      void quiesced.then((holds) => {
        const { operationId } = move
        const refused = holds.find((hold) => hold.status === 'rejected')
        if (refused) {
          post({ phase: 'refused', operationId, error: errorMessage(refused.reason) })
          return
        }
        const renames = placementsRenamedHere(
          useAppStore.getState(),
          openFilesOnMove(move, move.fromPath)
        )
        post({ phase: 'held', operationId, windowKey: currentWindowKey(), renames })
      })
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
