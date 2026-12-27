import { beforeEach, expect, it } from 'vitest'
import { stampCleanTabDiskBaseline } from '@/components/editor/external-changes/editor-clean-tab-disk-baseline'
import { createPureClientDesktopOverlaySync } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-sync'
import { useAppStore } from '@/store/index'
import {
  buildDiffEditorFileId,
  buildOwnedEditorFileId
} from '@/store/slices/editor/file-ids/editor-file-ids'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from './snapshot-api'

const PATH = '/worktree/a.txt'
const FILE_ID = buildOwnedEditorFileId(PATH, WT, ENV)

beforeEach(resetWebSessionTabsSyncTestState)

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
    sendPatch: (_environmentId, patch) => patches.push(patch)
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
