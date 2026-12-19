import type { AppState } from '../../../types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { editorTabNeedsSavePrompt } from './editor-tab-close-target'
import { isEditorTabContentType } from './editor-tab-content-type'

type PreviewPick = {
  /** The preview a new one may replace; none while the group's preview holds an unsaved draft. */
  replaceable: Tab | undefined
  /** The group's preview, when its close would need a save prompt: an edit whose tab has not yet
   *  lost its preview flag (its promotion still on its way, refused, or failed). */
  holdingDraft: Tab | undefined
}

/**
 * The preview a new preview meets in `groupId`, picked as main's placeContentTab picks it: never a
 * pinned one (its promotion is still on its way), and never one holding an unsaved draft.
 */
export function pickPreviewTab(
  state: AppState,
  tabs: readonly Tab[],
  groupId: string | undefined,
  replaces: (tab: Tab) => boolean
): PreviewPick {
  const preview = tabs.find(
    (tab) =>
      (!groupId || tab.groupId === groupId) && tab.isPreview && !tab.isPinned && replaces(tab)
  )
  const holdsDraft =
    preview !== undefined &&
    isEditorTabContentType(preview.contentType) &&
    editorTabNeedsSavePrompt(state, preview)
  return holdsDraft
    ? { replaceable: undefined, holdingDraft: preview }
    : { replaceable: preview, holdingDraft: undefined }
}

export function replaceablePreviewTab(
  state: AppState,
  tabs: readonly Tab[],
  groupId: string | undefined,
  replaces: (tab: Tab) => boolean
): Tab | undefined {
  return pickPreviewTab(state, tabs, groupId, replaces).replaceable
}
