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
import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'
import { isPureClientPartitionFrozenHost } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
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

/** Which texts the save just made put on disk; absent for a look that saves nothing. */
type SavedTexts = { hosts: ReadonlySet<ExecutionHostId>; onServers: boolean }

/**
 * A reload replaces the whole page, so every project's files count, moved or not. One is `inSession`
 * when its text is saved where its new page reads it. `payload`: what the window saves; null when it
 * saves nothing, as after a failed load of its session.
 */
function unsavedFilesOf(
  payload: WorkspaceSessionState | null,
  saved?: SavedTexts
): WslMoveUnsavedFile[] {
  const state = useAppStore.getState()
  const { hostIdByWorktreeId } = buildHostSessionRouting(state)
  const files = filesWithUnsavedEdits(state).map((file): WslMoveUnsavedFile => {
    const { worktreeId, relativePath: path } = file
    const fileKey = editorFileKey(file)
    const row =
      file.mode === 'edit'
        ? payload?.openFilesByWorktree?.[worktreeId]?.find(
            (entry) => entry.dirtyDraftContent !== undefined && editorFileKey(entry) === fileKey
          )
        : undefined
    const unsaved = { worktreeId, fileKey, path, inSession: row !== undefined }
    const hostId = hostIdByWorktreeId(worktreeId)
    if (!row || hostId === LOCAL_EXECUTION_HOST_ID) {
      return unsaved
    }
    if (!file.runtimeEnvironmentId && parseExecutionHostId(hostId)?.kind === 'runtime') {
      // Opened here before its project moved: only this computer's session has the text.
      return { ...unsaved, text: row.dirtyDraftContent }
    }
    const isSaved =
      !saved ||
      saved.hosts.has(hostId) ||
      (saved.onServers && isPureClientPartitionFrozenHost(hostId))
    return { ...unsaved, inSession: isSaved, onHost: true }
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

/** Main keeps a paired server's texts beside its session; false when one may not be on disk. */
async function saveServerTexts(state: Pick<AppState, 'openFiles'>): Promise<boolean> {
  if (!filesWithUnsavedEdits(state).some((file) => file.runtimeEnvironmentId)) {
    return true
  }
  try {
    const arrived = await flushPureClientDesktopOverlays()
    await window.api.session.flush({ unsavedTexts: true })
    return arrived
  } catch {
    return false
  }
}

async function saveTypedText(reason: WslMoveTypingLockReason): Promise<WslMoveWindowSave> {
  const opened = useAppStore.getState()
  if (!shouldPersistWorkspaceSession(opened)) {
    return { saved: reason === 'move', unsavedFiles: unsavedFilesOf(null) }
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
  const hosts = await persistWorkspaceSessionByHost(window.api.session, payload, state)
  const onServers = await saveServerTexts(state)
  return {
    saved: hosts.has(LOCAL_EXECUTION_HOST_ID) && chatsSaved && framesSaved.every(Boolean),
    unsavedFiles: unsavedFilesOf(payload, { hosts, onServers })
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
      shouldPersistWorkspaceSession(state) ? buildWorkspaceSessionPayload(state) : null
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
