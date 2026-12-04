import { useAppStore } from '@/store/index'
import {
  assertReadOnlyNotebookFits,
  opensNotebookOutOfSource
} from '../../../../../shared/editor/notebooks/notebook-file-size-limit'

/** Checks a notebook read before its tab shows it, and keeps a large one out of the text editor. */
export function admitNotebookRead(
  filePath: string,
  fileId: string,
  read: { content: string; readOnly?: boolean },
  tabReadOnly: boolean | undefined,
  reload: boolean
): void {
  assertReadOnlyNotebookFits(filePath, read, tabReadOnly)
  const state = useAppStore.getState()
  // Why before the content lands: the tab must never render the raw JSON in Source first.
  if (
    state.markdownViewMode[fileId] === 'source' &&
    opensNotebookOutOfSource(filePath, read.content, reload)
  ) {
    state.setMarkdownViewMode(fileId, 'rich')
  }
}
