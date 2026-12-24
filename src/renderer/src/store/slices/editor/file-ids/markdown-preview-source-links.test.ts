import { expect, it } from 'vitest'
import { markdownPreviewContent } from '@/components/editor/markdown-preview/markdown-preview-content'
import { collectRemovalUnsavedFiles } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { getEditorSaveTargetFile } from '@/components/editor/save/queue/editor-save-target'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { restoreSavedMarkdownPreviews } from '../../../../../../shared/workspace-layout/persistence/restore-saved-markdown-previews'
import { worktreeWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ownedEditorFileId } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { openFileOfLayoutEditorView } from '../tabs/open-file-layout-view'

const LOCAL = 'local-repo::/home/me/app'
const SSH = 'ssh-repo::/home/me/app'
const PATH = '/home/me/app/README.md'

const savedTab = (worktreeId: string, entityId: string): Tab => ({
  id: entityId,
  entityId,
  groupId: 'g',
  worktreeId,
  contentType: 'editor',
  label: '',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

/** The window after a restart: a preview saved under a bare path by an older build, source closed. */
function storeWithRestoredPreview() {
  const { session, views } = restoreSavedMarkdownPreviews(
    {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: { [LOCAL]: [savedTab(LOCAL, `markdown-preview::${PATH}`)] }
    },
    'local'
  )
  const tab = session.unifiedTabs![LOCAL]![0]!
  const store = createTestStore()
  store.setState({ openFiles: [openFileOfLayoutEditorView(views[LOCAL]![tab.id]!, tab)] })
  return store
}

const previewOf = (store: ReturnType<typeof createTestStore>) => {
  const { openFiles, editorDrafts } = store.getState()
  const preview = openFiles.find((file) => file.mode === 'markdown-preview')!
  return {
    savesInto: getEditorSaveTargetFile(preview, openFiles),
    shows: markdownPreviewContent(preview, editorDrafts, 'DISK').content
  }
}

it.each(['never opened', 'opened under the bare path, then closed'])(
  'keeps another host’s same-path file out of a restored preview whose source was %s',
  (source) => {
    const store = storeWithRestoredPreview()
    if (source !== 'never opened') {
      store.setState(({ openFiles }) => ({
        openFiles: openFiles.map((file) => ({ ...file, markdownPreviewSourceFileId: PATH }))
      }))
    }
    // An SSH workspace that reconnects brings its file in after the preview.
    store.getState().hydrateEditorSession(
      {
        ...getDefaultWorkspaceSession(),
        unifiedTabs: { [SSH]: [savedTab(SSH, PATH)] },
        openFilesByWorktree: {
          [SSH]: [
            {
              filePath: PATH,
              relativePath: 'README.md',
              worktreeId: SSH,
              language: 'markdown',
              dirtyDraftContent: 'REMOTE UNSAVED'
            }
          ]
        }
      },
      {
        replaceWorkspaceKeys: [SSH],
        additionalValidWorkspaceKeys: [worktreeWorkspaceKey(LOCAL), worktreeWorkspaceKey(SSH)]
      }
    )
    expect(store.getState().editorDrafts).toEqual({ [PATH]: 'REMOTE UNSAVED' })
    expect(previewOf(store)).toEqual({ savesInto: null, shows: 'DISK' })
    // Deleting the preview's workspace must not list, and so discard, the other host's draft.
    expect(collectRemovalUnsavedFiles(store.getState, [{ id: LOCAL }])).toEqual([])
  }
)

it('links a restored preview to its own source when that is opened later', () => {
  const store = storeWithRestoredPreview()
  store.getState().openFile({
    filePath: PATH,
    relativePath: 'README.md',
    worktreeId: LOCAL,
    language: 'markdown',
    mode: 'edit'
  })
  const source = store.getState().openFiles.find((file) => file.mode === 'edit')!
  store.getState().setEditorDraft(source.id, 'TYPED')
  expect(previewOf(store)).toMatchObject({ savesInto: { id: source.id }, shows: 'TYPED' })
})

it('names a paired preview’s source by this window’s id for the server, not the server’s own', () => {
  const view = {
    view: {
      mode: 'markdown-preview' as const,
      markdownPreviewSourceFileId: ownedEditorFileId(PATH, SSH, null)
    },
    file: {
      filePath: PATH,
      relativePath: 'README.md',
      language: 'markdown',
      runtimeEnvironmentId: 'env-1'
    }
  }
  expect(
    openFileOfLayoutEditorView(view, savedTab(SSH, 'preview')).markdownPreviewSourceFileId
  ).toBe('editor:ssh-repo%3A%3A%2Fhome%2Fme%2Fapp:env-1:%2Fhome%2Fme%2Fapp%2FREADME.md')
})
