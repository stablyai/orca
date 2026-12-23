import {
  beginPendingTab,
  afterPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { AppState } from '@/store/types'
import type { ClosedEditorTabSnapshot } from '../types/open-file'

export function rewriteRecentlyClosedEditorTabs(
  state: AppState,
  update: (file: ClosedEditorTabSnapshot) => ClosedEditorTabSnapshot
): AppState | Pick<AppState, 'recentlyClosedEditorTabsByWorktree'> {
  const history = state.recentlyClosedEditorTabsByWorktree
  const draft = recordDraft(history)
  for (const [id, stack] of Object.entries(history)) {
    let updated: ClosedEditorTabSnapshot[] | undefined
    for (const [index, file] of stack.entries()) {
      const next = update(file)
      if (next !== file) {
        updated ??= stack.slice()
        updated[index] = next
      }
    }
    if (updated) {
      draft.set(id, updated)
    }
  }
  const next = draft.finish()
  return next === history ? state : { recentlyClosedEditorTabsByWorktree: next }
}

export type MovingClosedTab = {
  file: ClosedEditorTabSnapshot
  pending: number
  open?: () => void
}

export const movingClosedTabs = new Map<ClosedEditorTabSnapshot, MovingClosedTab>()

export function isUnavailableClosedEditor(file: ClosedEditorTabSnapshot | undefined): boolean {
  if (!file) {
    return false
  }
  const move = movingClosedTabs.get(file)
  return !!(move?.open || (move?.file ?? file).hiddenByDelete)
}

export function takeClosedEditor(
  state: AppState,
  workspaceId: string,
  entry: ClosedEditorTabSnapshot
): Partial<AppState> {
  const editors = state.recentlyClosedEditorTabsByWorktree[workspaceId] ?? []
  const index = editors.indexOf(entry)
  if (index === -1) {
    return state
  }
  const kinds = state.recentlyClosedTabKindsByWorktree[workspaceId] ?? []
  let editor = 0
  const kind = kinds.findIndex((value) => value === 'editor' && editor++ === index)
  return {
    recentlyClosedEditorTabsByWorktree: {
      ...state.recentlyClosedEditorTabsByWorktree,
      [workspaceId]: editors.toSpliced(index, 1)
    },
    ...(kind === -1
      ? {}
      : {
          recentlyClosedTabKindsByWorktree: {
            ...state.recentlyClosedTabKindsByWorktree,
            [workspaceId]: kinds.toSpliced(kind, 1)
          }
        })
  }
}

/** A rename already moved these files on disk, including any waiting on Reopen. */
export function updateClosedEditorLocations(
  state: AppState,
  update: (file: ClosedEditorTabSnapshot) => ClosedEditorTabSnapshot
): AppState | Pick<AppState, 'recentlyClosedEditorTabsByWorktree'> {
  for (const move of movingClosedTabs.values()) {
    move.file = update(move.file)
  }
  return rewriteRecentlyClosedEditorTabs(state, (file) =>
    movingClosedTabs.has(file) ? file : update(file)
  )
}

export function openAfterMove(
  workspaceId: string,
  entry: ClosedEditorTabSnapshot,
  open: (file: ClosedEditorTabSnapshot) => void
): void {
  const move = movingClosedTabs.get(entry)
  if (!move) {
    open(entry)
    return
  }
  // Workspace teardown retires this request along with other in-flight opens.
  const request = createNonSecureContextUuid()
  const settle = beginPendingTab(request, workspaceId, entry.reopenId ?? entry.filePath, {
    kind: 'open',
    wrapsTab: true
  })
  afterPendingTab(request, (answer) => {
    if (answer !== null && !move.file.hiddenByDelete) {
      open(move.file)
    }
  })
  move.open = () => settle(request)
}
