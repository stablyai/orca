// A file is open in one window per workspace, so an open or a jump made in another window ends there.

import { windowHostId } from '@/lib/workspace/ownership/window-ownership-host'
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
  | { action: 'openPullRequestFileDiff'; args: Parameters<AppState['openPullRequestFileDiff']> }
  | { action: 'openConflictFile'; args: Parameters<AppState['openConflictFile']> }

type Message =
  | { kind: 'open'; workspaceId: string; tabId: string; call: EditorOpenCall }
  | { kind: 'reveal'; workspaceId: string; tabId: string; reveal: PendingEditorReveal }

const CHANNEL_NAME = 'orca:editor-opens-elsewhere'

let channel: BroadcastChannel | null = null

/** By this window's file id: the other window's tab main answered the file's last open with. */
const tabsElsewhere = new Map<string, { workspaceId: string; tabId: string }>()

// One channel object per window: a window does not hear its own messages.
function openChannel(): BroadcastChannel {
  channel ??= new BroadcastChannel(CHANNEL_NAME)
  return channel
}

/** Whether main answered an open with a tab only another window draws. */
export function isTabShownElsewhere(state: AppState, workspaceId: string, tabId: string): boolean {
  return (
    !state.unifiedTabsByWorktree?.[workspaceId]?.some((tab) => tab.id === tabId) &&
    isShownInAnotherWindow(workspaceId, windowHostId(state, workspaceId))
  )
}

/** Has the window that draws `tabId`, on the same file, make this open and the jump that follows it. */
export function openInWindowShowingTab(
  fileId: string,
  workspaceId: string,
  tabId: string,
  call: EditorOpenCall
): void {
  tabsElsewhere.set(fileId, { workspaceId, tabId })
  openChannel().postMessage({ kind: 'open', workspaceId, tabId, call } satisfies Message)
}

/** The file's last open ended in this window, so its jumps do too. */
export function keepRevealsHere(fileId: string): void {
  tabsElsewhere.delete(fileId)
}

/** Passes on a jump to the tab main answered its file's open with, when another window draws that tab. */
export function revealInWindowShowingFile(get: AppStoreGet, reveal: PendingEditorReveal): void {
  const { fileId } = reveal
  if (!fileId || reveal.viewStateId) {
    return
  }
  afterPendingEntityTabs(null, fileId, () => {
    const state = get()
    const target = tabsElsewhere.get(fileId)
    if (
      !target ||
      state.pendingEditorReveal !== reveal ||
      !isTabShownElsewhere(state, target.workspaceId, target.tabId)
    ) {
      return
    }
    tabsElsewhere.delete(fileId)
    state.setPendingEditorReveal(null)
    // The callbacks are this window's own.
    const { canApply: _can, onApplied: _done, ...sent } = reveal
    openChannel().postMessage({ kind: 'reveal', ...target, reveal: sent } satisfies Message)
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
    case 'openPullRequestFileDiff': {
      const [worktreeId, worktreePath, entry, pullRequest, language, options] = args
      return state.openPullRequestFileDiff(worktreeId, worktreePath, entry, pullRequest, language, {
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

function findTab(state: AppState, { workspaceId, tabId }: Message): Tab | undefined {
  return state.unifiedTabsByWorktree[workspaceId]?.find(({ id }) => id === tabId)
}

/** Makes the opens and jumps other windows send for files this window shows. */
export function installEditorOpensFromOtherWindows(unsubs: (() => void)[], get: AppStoreGet): void {
  // In order: a jump follows its open, which may first look the file up on disk.
  let last = Promise.resolve()
  const onMessage = ({ data }: MessageEvent<Message>): void => {
    if (data.kind === 'open') {
      const tab = findTab(get(), data)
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
      const tab = findTab(get(), data)
      // Each window names a file's record itself.
      const file = tab && get().openFiles.find(({ id }) => id === tab.entityId)
      if (!file) {
        return
      }
      if (lineRevealNeedsSourceView(file.filePath, file.language)) {
        get().setMarkdownViewMode(file.id, 'source')
      }
      const reveal = {
        ...data.reveal,
        filePath: file.filePath,
        fileId: file.id,
        viewStateId: data.tabId
      }
      scheduleEditorReveal(get, () => get().setPendingEditorReveal(reveal))
    })
  }
  const source = openChannel()
  source.addEventListener('message', onMessage)
  unsubs.push(() => source.removeEventListener('message', onMessage))
}
