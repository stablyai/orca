import type { AppState } from '../../../types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { editorTabNeedsSavePrompt } from './editor-tab-close-target'
import { isEditorTabContentType } from './editor-tab-content-type'

/** A preview whose close would need a save prompt: an edit whose promotion main has yet to apply. */
export function previewHoldsDraft(state: AppState, tab: Tab): boolean {
  return (
    tab.isPreview === true &&
    isEditorTabContentType(tab.contentType) &&
    editorTabNeedsSavePrompt(state, tab)
  )
}

/**
 * The preview a new preview replaces in `groupId`, picked as main's placeContentTab picks it: never
 * a pinned one (its promotion is still on its way), and one holding an unsaved draft is skipped for
 * the next.
 */
export function replaceablePreviewTab(
  state: AppState,
  tabs: readonly Tab[],
  groupId: string | undefined,
  replaces: (tab: Tab) => boolean
): Tab | undefined {
  return tabs.find(
    (tab) =>
      (!groupId || tab.groupId === groupId) &&
      tab.isPreview &&
      !tab.isPinned &&
      replaces(tab) &&
      !previewHoldsDraft(state, tab)
  )
}
