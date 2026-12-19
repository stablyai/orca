import type { AppState } from '../../../types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { editorTabNeedsSavePrompt } from './editor-tab-close-target'
import { isEditorTabContentType } from './editor-tab-content-type'

/**
 * The preview tab a new preview may replace in `groupId`, picked as main's placeContentTab picks
 * it: never a pinned one (its promotion is still on its way), and none when that one's close would
 * need a save prompt (an edit whose tab has not yet lost its preview flag).
 */
export function replaceablePreviewTab(
  state: AppState,
  tabs: readonly Tab[],
  groupId: string | undefined,
  replaces: (tab: Tab) => boolean
): Tab | undefined {
  const preview = tabs.find(
    (tab) =>
      (!groupId || tab.groupId === groupId) && tab.isPreview && !tab.isPinned && replaces(tab)
  )
  return preview &&
    !(isEditorTabContentType(preview.contentType) && editorTabNeedsSavePrompt(state, preview))
    ? preview
    : undefined
}
