import { flushSync } from 'react-dom'
import { create } from 'zustand'
import type {
  WslMoveTypingLockReason,
  WslMoveTypingLockRequest,
  WslMoveTypingLockResponse,
  WslMoveUnsavedFile,
  WslMoveWindowSave
} from '../../../../shared/wsl-move/wsl-move-typing-lock'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { unsavedCombinedDiffSections } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { filesWithUnsavedEdits } from '@/components/editor/save/flush/edits-dropped-on-close'
import {
  flushClosingEditorBuffers,
  flushEditorFrames
} from '@/components/editor/save/flush/editor-pending-flush'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWritesSettled
} from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  buildWorkspaceSessionPayload,
  shouldPersistWorkspaceSession
} from '@/lib/workspace/persistence/workspace-session'
import {
  buildHostSessionRouting,
  persistWorkspaceSessionByHost
} from '@/lib/workspace/persistence/workspace-session-host-persistence'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { useAppStore } from '@/store'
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

/** `payload`: what the window saves; null when it saves nothing, as after a failed load of its session. */
function unsavedFilesOf(
  payload: WorkspaceSessionState | null,
  reason: WslMoveTypingLockReason
): WslMoveUnsavedFile[] {
  const state = useAppStore.getState()
  const routing = reason === 'move' ? null : buildHostSessionRouting(state)
  const files = filesWithUnsavedEdits(state).flatMap((file) => {
    const fileKey = editorFileKey(file)
    // Only local writes acknowledge skipped saves. Paired overlays can still be pending.
    const local =
      !routing ||
      (!file.runtimeEnvironmentId &&
        routing.hostIdByWorktreeId(file.worktreeId) === LOCAL_EXECUTION_HOST_ID)
    const inSession =
      file.mode === 'edit' &&
      local &&
      (payload?.openFilesByWorktree?.[file.worktreeId] ?? []).some(
        (row) => row.dirtyDraftContent !== undefined && editorFileKey(row) === fileKey
      )
    return inSession && file.runtimeEnvironmentId
      ? []
      : [{ worktreeId: file.worktreeId, fileKey, path: file.relativePath, inSession }]
  })
  const diffs =
    reason === 'move'
      ? []
      : unsavedCombinedDiffSections().map(({ worktreeId, section }) => {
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

async function saveTypedText(reason: WslMoveTypingLockReason): Promise<WslMoveWindowSave> {
  const opened = useAppStore.getState()
  if (!shouldPersistWorkspaceSession(opened)) {
    return { saved: reason !== 'give-back', unsavedFiles: unsavedFilesOf(null, reason) }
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
  return {
    saved: stored && chatsSaved && framesSaved.every(Boolean),
    unsavedFiles: unsavedFilesOf(payload, reason)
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
      request.reason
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
