import { readMarkdownDropContent } from '@/lib/files/drop/markdown-drop-read-scope'
import type { MarkdownDropReadScope } from '../../../../../shared/document-preview/doc-preview-file-access'
import type { FileContent } from './editor-panel-content-types'

export async function loadMarkdownDropFileContent(
  scope: MarkdownDropReadScope,
  filePath: string,
  useInitial: boolean
): Promise<FileContent> {
  try {
    return {
      ...(await readMarkdownDropContent(scope, filePath, useInitial)),
      markdownDropReadScope: scope
    }
  } catch (error) {
    return {
      content: '',
      isBinary: false,
      loadError: error instanceof Error ? error.message : 'Markdown drop read failed',
      markdownDropReadScope: scope
    }
  }
}
