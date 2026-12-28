// A file is open in one window per workspace, so an open or a jump made in another window ends there.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isShownInAnotherWindow } from '@/runtime/workspace-layout/frames/layout-frame-source-holds'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import type { AppState, AppStoreGet } from '../../../types'
import type { PendingEditorReveal } from '../types/pending-editor-reveal'
import { scheduleEditorReveal } from '../focus/editor-focus-reveal'

export type EditorOpenCall =
  | { action: 'openFile'; args: Parameters<AppState['openFile']> }
  | { action: 'openDiff'; args: Parameters<AppState['openDiff']> }
  | { action: 'openBranchDiff'; args: Parameters<AppState['openBranchDiff']> }
  | { action: 'openCommitDiff'; args: Parameters<AppState['openCommitDiff']> }
  | { action: 'openConflictFile'; args: Parameters<AppState['openConflictFile']> }

type Message =
  | { kind: 'open'; workspaceId: string; tabId: string; call: EditorOpenCall }
  | { kind: 'reveal'; fileId: string; reveal: PendingEditorReveal }

const CHANNEL_NAME = 'orca:editor-opens-elsewhere'

let channel: BroadcastChannel | null = null

// One channel object per window: a window does not hear its own messages.
function openChannel(): BroadcastChannel {
  channel ??= new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** Whether main answered an open with a tab only another window draws. */
export function isTabShownElsewhere(state: AppState, workspaceId: string, tabId: string): boolean {
  return (
    !state.unifiedTabsByWorktree?.[workspaceId]?.some((tab) => tab.id === tabId) &&
    isShownInAnotherWindow(
      workspaceId,
      runtimeEnvironmentIdUnlessTwin(state, workspaceId) ?? undefined
    )
  )
}

/** Has the window that draws `tabId`, on the same file, make this open. */
export function openInWindowShowingTab(
  workspaceId: string,
  tabId: string,
  call: EditorOpenCall
): void {
  openChannel().postMessage({ kind: 'open', workspaceId, tabId, call } satisfies Message)
}

/** Passes on a jump into a file this window does not have open once its open is answered. */
export function revealInWindowShowingFile(get: AppStoreGet, reveal: PendingEditorReveal): void {
  const { fileId } = reveal
  if (!fileId) {
    return
  }
  afterPendingEntityTabs(null, fileId, () => {
    const state = get()
    if (state.pendingEditorReveal !== reveal || state.openFiles.some(({ id }) => id === fileId)) {
      return
    }
    state.setPendingEditorReveal(null)
    // The view and the callbacks are this window's own.
    const { viewStateId: _view, canApply: _can, onApplied: _done, ...sent } = reveal
    openChannel().postMessage({ kind: 'reveal', fileId, reveal: sent } satisfies Message)
  })
}

async function openHere(
  state: AppState,
  fileId: string,
  { action, args }: EditorOpenCall
): Promise<void> {
  switch (action) {
    case 'openFile': {
      const [file, options] = args
      // Each window counts its own host reconnects, so the sender's record would look outdated here.
      const { operationProvenance } = state.openFiles.find(({ id }) => id === fileId) ?? {}
      await state.openFile({ ...file, operationProvenance }, options)
      return
    }
    case 'openDiff':
      return state.openDiff(...args)
    case 'openBranchDiff':
      return state.openBranchDiff(...args)
    case 'openCommitDiff':
      return state.openCommitDiff(...args)
    case 'openConflictFile':
      return state.openConflictFile(...args)
  }
}

/** Makes the opens and jumps other windows send for files this window shows. */
export function installEditorOpensFromOtherWindows(unsubs: (() => void)[], get: AppStoreGet): void {
  // In order: a jump follows its open, which may first look the file up on disk.
  let last = Promise.resolve()
  const onMessage = ({ data }: MessageEvent<Message>): void => {
    if (data.kind === 'open') {
      const tab = get().unifiedTabsByWorktree[data.workspaceId]?.find(({ id }) => id === data.tabId)
      if (tab) {
        last = last
          .then(() => openHere(get(), tab.entityId, data.call))
          .catch((error: unknown) => {
            console.warn('[editor] Failed to open a file for another window:', error)
          })
      }
      return
    }
    void last.then(() => {
      const file = get().openFiles.find(({ id }) => id === data.fileId)
      if (!file) {
        return
      }
      if (lineRevealNeedsSourceView(file.filePath, file.language)) {
        get().setMarkdownViewMode(file.id, 'source')
      }
      scheduleEditorReveal(get, () => get().setPendingEditorReveal(data.reveal))
    })
  }
  const source = openChannel()
  source.addEventListener('message', onMessage)
  unsubs.push(() => source.removeEventListener('message', onMessage))
}
