import {
  beginPendingTab,
  afterPendingTab,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { AppState } from '../../../types'
import {
  isTabShownElsewhere,
  keepRevealsHere,
  openInWindowShowingTab,
  type EditorOpenCall
} from '../opening/open-in-window-showing-file'
import { editorContentIsReferenced } from './workspace-editor-files'
import { hasLocalDraft } from '../closing/edits-dropped-on-close'

/** Protect the content before a reducer publishes it, until the synchronous or main-owned tab settles. */
export function editorPlacementIntent(
  get: () => AppState,
  workspaceId: string,
  /** The open itself, for the window that already shows its file. */
  call?: EditorOpenCall
) {
  let settle: ((outcome: string | null) => void) | undefined
  let entityId = ''
  let proposedTabId: string | null = null
  const requestId = createBrowserUuid()
  const onSettled = (outcome: string | null) => {
    // Main answers with this window's own id when only its frame is late.
    const isElsewhere =
      outcome !== null &&
      outcome !== proposedTabId &&
      isTabShownElsewhere(get(), workspaceId, outcome)
    const isUnused = outcome === null || (isElsewhere && !hasLocalDraft(get(), entityId))
    if (isUnused && entityId && !editorContentIsReferenced(get(), entityId)) {
      get().closeFile(entityId, {
        captureRecentlyClosed: false,
        recordOnly: isElsewhere
      })
    }
    if (isElsewhere) {
      // The open selected its file; go back to the tab that is still shown here.
      const groupId = get().activeGroupIdByWorktree[workspaceId]
      if (groupId) {
        get().focusGroup(workspaceId, groupId)
      }
      if (call) {
        openInWindowShowingTab(entityId, workspaceId, outcome, call)
      }
    } else {
      keepRevealsHere(entityId)
    }
  }
  return {
    register(id: string) {
      entityId = id
      if (!settle) {
        settle = beginPendingTab(requestId, workspaceId, id, { kind: 'open', wrapsTab: true })
        afterPendingTab(requestId, onSettled)
      }
    },
    finish(open: (() => string) | null) {
      if (!isPendingTab(requestId)) {
        return
      }
      try {
        proposedTabId = open?.() ?? null
      } catch (error) {
        settle?.(null)
        throw error
      }
      if (proposedTabId === null) {
        settle?.(null)
      } else {
        afterPendingTab(proposedTabId, (outcome) => settle?.(outcome))
      }
      return proposedTabId
    }
  }
}
