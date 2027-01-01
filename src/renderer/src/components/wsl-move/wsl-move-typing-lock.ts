import { flushSync } from 'react-dom'
import { create } from 'zustand'
import type {
  WslMoveTypingLockReason,
  WslMoveTypingLockRequest,
  WslMoveTypingLockResponse,
  WslMoveUnsavedFile,
  WslMoveWindowSave
} from '#shared/wsl-move/wsl-move-typing-lock'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { editorFileKey } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { unsavedCombinedDiffSections } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { filesWithUnsavedEdits } from '@/store/slices/editor/closing/edits-dropped-on-close'
import {
  flushClosingEditorBuffers,
  flushEditorFrames
} from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  buildWorkspaceSessionPayload,
  shouldPersistWorkspaceSession
} from '@/lib/workspace/persistence/workspace-session'
import {
  buildHostSessionRouting,
  persistWorkspaceSessionByHost
} from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import {
  flushPureClientDesktopOverlays,
  sendsPureClientOverlayOf
} from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import { isSkippedMainOwnedPartition } from '@/lib/workspace/persistence/secondary-window-session-patch'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'

/** Why the window takes no input: main is about to replace this page. Null when it does. */
export const useWslMoveTypingLock = create<{ reason: WslMoveTypingLockReason | null }>(() => ({
  reason: null
}))

// The dialog traps focus; this also stops input to an element that takes focus back from code.
const INPUT_EVENTS = ['keydown', 'beforeinput', 'compositionstart', 'paste', 'cut', 'drop'] as const

function blockInput(event: Event): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}

function setLocked(reason: WslMoveTypingLockReason | null): void {
  for (const type of INPUT_EVENTS) {
    if (reason) {
      window.addEventListener(type, blockInput, true)
    } else {
      window.removeEventListener(type, blockInput, true)
    }
  }
  // Now, not on the next frame: a hidden window draws none, and the dialog's focus move ends an
  // open IME composition, whose text the save below must include.
  flushSync(() => useWslMoveTypingLock.setState({ reason }))
}

/** Whether a save under the lock can store texts of the host's projects. */
function canSaveFor(hostId: ExecutionHostId): boolean {
  const host = parseExecutionHostId(hostId)
  return (
    !isSkippedMainOwnedPartition(hostId) ||
    (host?.kind === 'runtime' && sendsPureClientOverlayOf(host.environmentId))
  )
}

/**
 * A reload replaces the whole page, so every project's files count, moved or not. `payload`: what
 * the window saves; null when it saves nothing, as after a failed load of its session. Before a
 * save (not `justSaved`) main compares only the texts that save cannot store, afterwards all.
 */
function unsavedFilesOf(
  payload: WorkspaceSessionState | null,
  justSaved: boolean
): WslMoveUnsavedFile[] {
  const state = useAppStore.getState()
  const { hostIdByWorktreeId } = buildHostSessionRouting(state)
  const textsByWorktree = new Map<string, Map<string, string | undefined>>()
  const textOf = (worktreeId: string, fileKey: string): string | undefined => {
    let texts = textsByWorktree.get(worktreeId)
    if (!texts) {
      const rows = payload?.openFilesByWorktree?.[worktreeId] ?? []
      texts = new Map(rows.map((row) => [editorFileKey(row), row.dirtyDraftContent]))
      textsByWorktree.set(worktreeId, texts)
    }
    return texts.get(fileKey)
  }
  const savableHosts = new Map<ExecutionHostId, boolean>()
  const canSave = (hostId: ExecutionHostId): boolean => {
    const known = savableHosts.get(hostId) ?? canSaveFor(hostId)
    savableHosts.set(hostId, known)
    return known
  }
  const files = filesWithUnsavedEdits(state).map((file): WslMoveUnsavedFile => {
    const { worktreeId, relativePath: path } = file
    const fileKey = editorFileKey(file)
    const text = file.mode === 'edit' ? textOf(worktreeId, fileKey) : undefined
    const unsaved = { worktreeId, fileKey, path, inSession: text !== undefined }
    const hostId = hostIdByWorktreeId(worktreeId)
    // Opened here before its project moved: only this computer's session has the text.
    const openedHere =
      !file.runtimeEnvironmentId && parseExecutionHostId(hostId)?.kind === 'runtime'
    if (text === undefined || (!justSaved && !openedHere && canSave(hostId))) {
      return unsaved
    }
    const isLocal = openedHere || hostId === LOCAL_EXECUTION_HOST_ID
    return { ...unsaved, text, ...(isLocal ? {} : { hostId }) }
  })
  const diffs = unsavedCombinedDiffSections().map(({ worktreeId, section }) => {
    const worktree = findKnownWorktreeById(state, worktreeId)
    return {
      worktreeId,
      fileKey: section.key,
      path: section.path,
      inSession: false,
      workspaceName: worktree && resolveWorktreeDisplayName(worktree)
    }
  })
  return [...files, ...diffs]
}

/** Best effort: main compares each text with what it holds, so one that did not arrive still waits. */
async function sendServerTexts(state: Pick<AppState, 'openFiles'>): Promise<void> {
  if (filesWithUnsavedEdits(state).some((file) => file.runtimeEnvironmentId)) {
    await flushPureClientDesktopOverlays().catch(() => false)
  }
}

async function saveTypedText(reason: WslMoveTypingLockReason): Promise<WslMoveWindowSave> {
  const opened = useAppStore.getState()
  if (!shouldPersistWorkspaceSession(opened)) {
    return { saved: reason === 'move', unsavedFiles: unsavedFilesOf(null, false) }
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
  const fileIds = opened.openFiles.map((file) => file.id)
  const framesSaved = await Promise.all(
    fileIds.map((fileId) => flushEditorFrames(useAppStore.getState(), fileId))
  )
  flushClosingEditorBuffers(useAppStore.getState(), fileIds)
  flushNativeChatComposerDrafts()
  const chatsSaved = await nativeChatComposerDraftWritesSettled()
  const state = useAppStore.getState()
  const payload = buildWorkspaceSessionPayload(state)
  const stored = await persistWorkspaceSessionByHost(window.api.session, payload, state)
  await sendServerTexts(state)
  return {
    saved: stored && chatsSaved && framesSaved.every(Boolean),
    unsavedFiles: unsavedFilesOf(payload, true)
  }
}

export async function followWslMoveTypingLock(
  request: WslMoveTypingLockRequest,
  respond: (response: WslMoveTypingLockResponse) => void
): Promise<void> {
  if (request.phase === 'unlock') {
    setLocked(null)
    return
  }
  if (request.phase === 'check') {
    const state = useAppStore.getState()
    const unsavedFiles = unsavedFilesOf(
      shouldPersistWorkspaceSession(state) ? buildWorkspaceSessionPayload(state) : null,
      false
    )
    respond({ requestId: request.requestId, saved: true, unsavedFiles })
    return
  }
  setLocked(request.reason)
  const save = await saveTypedText(request.reason).catch((error: unknown): WslMoveWindowSave => {
    console.warn('[wsl-move] This window could not save before the move:', error)
    return { saved: false, unsavedFiles: [] }
  })
  respond({ requestId: request.requestId, ...save })
}
