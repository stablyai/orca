import { beforeEach, expect, it } from 'vitest'
import {
  editorBytesDocument,
  loadEditorBytes,
  setEditorBytesDraft
} from '@/components/editor/save/bytes/editor-bytes-documents'
import { stampCleanTabDiskBaseline } from '@/components/editor/external-changes/editor-clean-tab-disk-baseline'
import { createPureClientDesktopOverlaySync } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-sync'
import { useAppStore } from '@/store/index'
import {
  buildDiffEditorFileId,
  buildOwnedEditorFileId
} from '@/store/slices/editor/file-ids/editor-file-ids'
import { pureClientDraftTabKey } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from './snapshot-api'

const PATH = '/worktree/a.txt'
const FILE_ID = buildOwnedEditorFileId(PATH, WT, ENV)

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('shows moved unsaved text when a starting host lists its tab again', () => {
  const tab: RuntimeMobileSessionTabsResult['tabs'][number] = {
    type: 'file',
    id: 'host-tab-a',
    title: 'a.txt',
    filePath: PATH,
    relativePath: 'a.txt',
    language: 'plaintext',
    isDirty: false,
    isActive: true
  }
  useAppStore.setState({
    openFiles: [
      {
        id: FILE_ID,
        filePath: PATH,
        relativePath: 'a.txt',
        worktreeId: WT,
        language: 'plaintext',
        mode: 'edit',
        isDirty: true,
        runtimeEnvironmentId: ENV,
        fromProjectMove: true
      }
    ],
    editorDrafts: { [FILE_ID]: 'disk + moved' }
  })
  for (const [index, tabs] of [[tab], [], [tab]].entries()) {
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, makeSnapshot(tabs, { snapshotVersion: index + 1 }), ENV)
    )
  }
  // The user opens the tab.
  stampCleanTabDiskBaseline(FILE_ID, { content: 'disk', isBinary: false })

  const state = useAppStore.getState()
  expect(state.unifiedTabsByWorktree[WT]?.map((entry) => entry.entityId)).toEqual([FILE_ID])
  expect(state.openFiles.find((file) => file.id === FILE_ID)?.isDirty).toBe(true)
  expect(state.editorDrafts[FILE_ID]).toBe('disk + moved')
  const patches: PureClientDesktopOverlayPatch[] = []
  createPureClientDesktopOverlaySync(ENV, {
    sendPatch: (_environmentId, patch) => (patches.push(patch), true)
  }).sync(state, true)
  const saved = patches[0]?.draftsSet?.[pureClientDraftTabKey(WT, PATH)]
  expect(saved?.dirtyDraftContent).toBe('disk + moved')
})

it.each([
  { mode: 'edit', fileId: FILE_ID },
  {
    mode: 'diff',
    diffSource: 'unstaged',
    fileId: buildDiffEditorFileId(WT, 'unstaged', 'a.txt', ENV)
  }
] as const)('keeps typed text when the host closes its own $mode tab', ({ fileId, ...view }) => {
  const tab: RuntimeMobileSessionTabsResult['tabs'][number] = {
    type: 'file',
    id: 'host-tab-a',
    title: 'a.txt',
    filePath: PATH,
    relativePath: 'a.txt',
    language: 'plaintext',
    isDirty: false,
    isActive: true,
    ...view
  }
  useAppStore.setState({
    openFiles: [
      {
        id: fileId,
        filePath: PATH,
        relativePath: 'a.txt',
        worktreeId: WT,
        language: 'plaintext',
        isDirty: true,
        runtimeEnvironmentId: ENV,
        ...view
      }
    ],
    editorDrafts: { [fileId]: 'typed' }
  })
  for (const [index, tabs] of [[tab], []].entries()) {
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, makeSnapshot(tabs, { snapshotVersion: index + 1 }), ENV)
    )
  }
  stampCleanTabDiskBaseline(fileId, { content: 'disk', isBinary: false })

  const state = useAppStore.getState()
  expect(state.unifiedTabsByWorktree[WT]?.map((entry) => entry.entityId)).toEqual([fileId])
  expect(state.openFiles).toMatchObject([
    { id: fileId, isDirty: true, mirroredFromRuntimeSession: undefined }
  ])
  expect(state.editorDrafts[fileId]).toBe('typed')
})

it.each([
  { layout: 'the client groups', preserveLocalLayout: true },
  { layout: 'the host groups', preserveLocalLayout: false }
])('keeps typed text when the host shows another file in its tab ($layout)', (options) => {
  const hostTab = (name: string): RuntimeMobileSessionTabsResult['tabs'][number] => ({
    type: 'file',
    id: 'host-tab',
    title: name,
    filePath: `/worktree/${name}`,
    relativePath: name,
    language: 'plaintext',
    mode: 'edit',
    isDirty: false,
    isActive: true
  })
  let snapshotVersion = 0
  const receive = (tabs: RuntimeMobileSessionTabsResult['tabs']): void => {
    snapshotVersion += 1
    const snapshot = makeSnapshot(tabs, {
      snapshotVersion,
      activeTabType: 'file',
      tabGroups: [
        { id: 'host-group-1', activeTabId: 'host-tab', tabOrder: tabs.map((tab) => tab.id) }
      ]
    })
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, snapshot, ENV, undefined, options)
    )
  }
  const shownFiles = () => {
    const state = useAppStore.getState()
    const tabs = state.unifiedTabsByWorktree[WT] ?? []
    const groups = state.groupsByWorktree[WT] ?? []
    const fileOf = (tabId: string | null) => tabs.find((tab) => tab.id === tabId)?.entityId
    return {
      tabCount: tabs.length,
      placed: groups.flatMap((group) => group.tabOrder.map(fileOf)),
      groupActive: fileOf(
        groups.find((group) => group.id === state.activeGroupIdByWorktree[WT])?.activeTabId ?? null
      ),
      active: state.activeFileIdByWorktree[WT]
    }
  }

  receive([hostTab('a.txt')])
  useAppStore.getState().setEditorDraft(FILE_ID, 'typed')
  useAppStore.getState().markFileDirty(FILE_ID, true)
  receive([hostTab('b.txt')])
  const otherFileId = buildOwnedEditorFileId('/worktree/b.txt', WT, ENV)
  expect(shownFiles()).toEqual({
    tabCount: 2,
    placed: [FILE_ID, otherFileId],
    groupActive: FILE_ID,
    active: FILE_ID
  })

  receive([])
  expect(shownFiles()).toEqual({
    tabCount: 1,
    placed: [FILE_ID],
    groupActive: FILE_ID,
    active: FILE_ID
  })
  expect(useAppStore.getState().openFiles).toMatchObject([{ id: FILE_ID, isDirty: true }])
  expect(useAppStore.getState().editorDrafts[FILE_ID]).toBe('typed')
})

it.each([
  ['omitted', undefined],
  ['clean', 'form.pdf'],
  ['renamed', 'other.pdf']
] as const)('keeps local bytes when the mirrored file is %s', (_, nextName) => {
  const fileId = buildOwnedEditorFileId('/worktree/form.pdf', WT, ENV)
  const receive = (snapshotVersion: number, name?: string) => {
    const tabs: RuntimeMobileSessionTabsResult['tabs'] = []
    if (name) {
      tabs.push({
        type: 'file',
        id: 'host-tab',
        title: name,
        filePath: `/worktree/${name}`,
        relativePath: name,
        language: 'pdf',
        isDirty: false,
        isActive: true
      })
    }
    useAppStore.setState((state) =>
      applyWebSessionTabsSnapshot(state, makeSnapshot(tabs, { snapshotVersion }), ENV)
    )
  }
  receive(1, 'form.pdf')
  loadEditorBytes(fileId, { fileType: 'pdf', bytes: new Uint8Array([1]) }, 'base', undefined)
  setEditorBytesDraft(fileId, { fileType: 'pdf', bytes: new Uint8Array([2]) })
  receive(2, nextName)

  const state = useAppStore.getState()
  expect(state.openFiles.find((file) => file.id === fileId)?.isDirty).toBe(true)
  expect(editorBytesDocument(fileId)?.bytes).toEqual(new Uint8Array([2]))
  expect(state.unifiedTabsByWorktree[WT]?.map((tab) => tab.entityId)).toContain(fileId)
})
