import { expect, it } from 'vitest'
import { seedCachedFileContents, syncEditorPanelContentCache } from './editor-panel-content-cache'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { MarkdownDropReadScope } from '../../../../../shared/document-preview/doc-preview-file-access'

const scope: MarkdownDropReadScope = {
  version: 1,
  workspaceId: 'wt',
  workspaceRoot: '/repo',
  executionHostId: 'local',
  runtimeEnvironmentId: null,
  relativePath: 'a.md',
  canonicalRoot: '/repo',
  canonicalPath: '/repo/a.md',
  generation: '1'
}

it('never seeds previously verified scoped disk content before revalidation', () => {
  const files = [{ id: 'preview' }] as OpenFile[]
  syncEditorPanelContentCache(
    { preview: { content: 'private', isBinary: false, markdownDropReadScope: scope } },
    {},
    files
  )
  expect(seedCachedFileContents(files, scope, 'preview').preview).toBeUndefined()
  syncEditorPanelContentCache(
    {
      preview: { content: '', isBinary: false, loadError: 'denied', markdownDropReadScope: scope }
    },
    {},
    files
  )
  expect(seedCachedFileContents(files, scope, 'preview').preview).toBeUndefined()
})
