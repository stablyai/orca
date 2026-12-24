import { expect, it } from 'vitest'
import { markdownPreviewContent } from '@/components/editor/markdown-preview/markdown-preview-content'
import { collectRemovalUnsavedFiles } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { getEditorSaveTargetFile } from '@/components/editor/save/queue/editor-save-target'
import { buildLayoutFrameSlices } from '@/store/workspace-layout/frames/workspace-layout-frame-slices'
import { buildLayoutFrameStorePatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { restoreSavedMarkdownPreviews } from '../../../../../../shared/workspace-layout/persistence/restore-saved-markdown-previews'
import { loadWorkspaceLayoutWithoutReport } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { publishWorkspaceLayout } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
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
    'local',
    { rootOf: () => '/home/me/app', idAt: () => undefined }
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

const sshSession: WorkspaceSessionState = {
  ...getDefaultWorkspaceSession(),
  unifiedTabs: { [SSH]: [savedTab(SSH, PATH)] },
  tabGroups: { [SSH]: [{ id: 'g', worktreeId: SSH, activeTabId: PATH, tabOrder: [PATH] }] },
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
}

const reconnect = (store: ReturnType<typeof createTestStore>): void =>
  store.getState().hydrateEditorSession(sshSession, {
    replaceWorkspaceKeys: [SSH],
    additionalValidWorkspaceKeys: [worktreeWorkspaceKey(LOCAL), worktreeWorkspaceKey(SSH)]
  })

function layoutFrame(store: ReturnType<typeof createTestStore>): void {
  const { layout, facts, desktopView } = loadWorkspaceLayoutWithoutReport(
    'local',
    sshSession,
    nameBasedLoadContext()
  )
  const layouts = {
    [SSH]: publishWorkspaceLayout(layout.workspaces[SSH]!, 'local', desktopView.editorDrafts[SSH])
  }
  store.setState(
    buildLayoutFrameStorePatch(
      store.getState(),
      buildLayoutFrameSlices({ layouts, facts, view: desktopView }),
      [SSH]
    )
  )
}

it.each([
  { source: 'never opened', arrive: reconnect },
  { source: 'opened under the bare path, then closed', arrive: reconnect },
  { source: 'opened under the bare path, then closed', arrive: layoutFrame }
])(
  'keeps another host’s same-path file from $arrive.name out of a preview whose source was $source',
  ({ source, arrive }) => {
    const store = storeWithRestoredPreview()
    if (source !== 'never opened') {
      store.setState(({ openFiles }) => ({
        openFiles: openFiles.map((file) => ({ ...file, markdownPreviewSourceFileId: PATH }))
      }))
    }
    arrive(store)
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

it('opens a preview under an id that names its workspace, host and path', () => {
  const store = createTestStore()
  store.getState().openMarkdownPreview({
    filePath: PATH,
    relativePath: 'README.md',
    worktreeId: SSH,
    language: 'markdown',
    runtimeEnvironmentId: null
  })
  expect(store.getState().openFiles.map((file) => file.id)).toEqual([
    'markdown-preview::editor:ssh-repo%3A%3A%2Fhome%2Fme%2Fapp:this-computer:%2Fhome%2Fme%2Fapp%2FREADME.md'
  ])
})

it('keeps a renamed workspace’s preview apart from a new workspace at the old path', () => {
  const store = createTestStore()
  const file = { filePath: PATH, relativePath: 'README.md', language: 'markdown' }
  const open = () => store.getState().openMarkdownPreview({ ...file, worktreeId: LOCAL })
  open()
  store.getState().migrateWorktreeIdentity(LOCAL, 'local-repo::/home/me/renamed')
  open()
  expect(store.getState().openFiles.map(({ worktreeId }) => worktreeId)).toEqual([
    'local-repo::/home/me/renamed',
    LOCAL
  ])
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
