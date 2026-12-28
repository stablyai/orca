// A file is open in one window per workspace, so an open or a jump made in another window ends there.

import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isShownInAnotherWindow } from '@/runtime/workspace-layout/frames/layout-frame-source-holds'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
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
    // Closing the record this window has no tab for already cleared the jump.
    const isSuperseded = state.pendingEditorReveal !== null && state.pendingEditorReveal !== reveal
    if (isSuperseded || state.openFiles.some(({ id }) => id === fileId)) {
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
  tab: Pick<Tab, 'entityId' | 'groupId'>,
  { action, args }: EditorOpenCall
): Promise<void> {
  // The sender's group is its own; another one here would get a second tab on the file.
  const placement = { targetGroupId: tab.groupId }
  switch (action) {
    case 'openFile': {
      const [file, options] = args
      // Each window counts its own host reconnects, so the sender's record would look outdated here.
      const { operationProvenance } = state.openFiles.find(({ id }) => id === tab.entityId) ?? {}
      await state.openFile({ ...file, operationProvenance }, { ...options, ...placement })
      return
    }
    case 'openDiff': {
      const [worktreeId, filePath, relativePath, language, staged, options] = args
      return state.openDiff(worktreeId, filePath, relativePath, language, staged, {
        ...options,
        ...placement
      })
    }
    case 'openBranchDiff': {
      const [worktreeId, worktreePath, entry, compare, language, options] = args
      return state.openBranchDiff(worktreeId, worktreePath, entry, compare, language, {
        ...options,
        ...placement
      })
    }
    case 'openCommitDiff': {
      const [worktreeId, worktreePath, entry, compare, language, options] = args
      return state.openCommitDiff(worktreeId, worktreePath, entry, compare, language, {
        ...options,
        ...placement
      })
    }
    case 'openConflictFile': {
      const [worktreeId, worktreePath, entry, language, options] = args
      return state.openConflictFile(worktreeId, worktreePath, entry, language, {
        ...options,
        ...placement
      })
    }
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
          .then(() => openHere(get(), tab, data.call))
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
