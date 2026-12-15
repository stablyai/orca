// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import {
  adoptMirroredEditorBuffers,
  invalidateEditorBufferRecordForFile,
  liveEditorBufferRecord,
  nextEditorDiskOrder,
  updateEditorBuffer
} from './editor-buffer-record'
import { reconcileEditorBufferRecords } from './editor-buffer-reconcile'
import { showEditorBufferView } from './editor-buffer-reconcile-write'
import { buildHydratedEditorSessionState } from '../hydration/hydrated-editor-session-state'
import { applyOpenFileToState, type OpenFileApplyScratch } from '../opening/open-file-apply'
import {
  commitEditorDiskBaseline,
  settleEditorRecordAfterWrite
} from '@/components/editor/save/queue/editor-save-rebaseline'
import { reloadTabContentFromDisk } from '@/components/editor/external-changes/ExternalFileChangeBanner'
import {
  applyOrderedFileContent,
  applySavedEditorTextToState,
  markFileContentsStaleAtOrder,
  pruneClosedFileContentState
} from '@/components/editor/model-lifetime/buffer-text/editor-buffer-adapter'

const root = '/repo'
const wt1 = 'R::repo-1'
const wt2 = 'R::repo-2'
const filePath = `${root}/notes.md`
const fileId = `${wt1}::${filePath}`

function makeFile(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: fileId,
    filePath,
    relativePath: 'notes.md',
    worktreeId: wt1,
    mode: 'edit',
    language: 'markdown',
    isDirty: false,
    ...overrides
  }
}

describe('EditorBufferRecord diskOrder lifecycle, producers, and ordered panel state', () => {
  let initialState: ReturnType<typeof useAppStore.getState>

  beforeEach(() => {
    initialState = useAppStore.getState()
    useAppStore.setState({
      activeWorktreeId: wt1,
      activeWorkspaceExecutionHostId: 'local',
      repos: [
        {
          id: 'R',
          path: root,
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'local',
          connectionId: null
        }
      ],
      worktreesByRepo: {
        R: [
          makeWorktree({ id: wt1, repoId: 'R', path: root, hostId: 'local' }),
          makeWorktree({ id: wt2, repoId: 'R', path: root, hostId: 'local' })
        ]
      },
      openFiles: [makeFile()],
      editorDrafts: {}
    })
  })

  afterEach(() => {
    useAppStore.setState(initialState, true)
  })

  it('strips order fields from mirrors, preserves openFiles on order-only writes, and reseeds on close/reopen, adopt, move, reattach and hydration', () => {
    const first = liveEditorBufferRecord(useAppStore.getState(), fileId)!
    expect(first.record.diskOrder).toBeGreaterThan(0)
    expect(first.record.committedDiskOrder).toBeUndefined()
    expect('diskOrder' in useAppStore.getState().openFiles[0]).toBe(false)

    // Order-only update advances record without replacing openFiles.
    const beforeFiles = useAppStore.getState().openFiles
    const committedTicket = nextEditorDiskOrder()
    const orderOnly = updateEditorBuffer(useAppStore.getState(), fileId, {
      diskOrder: committedTicket,
      committedDiskOrder: committedTicket
    })
    expect(orderOnly.openFiles).toBe(beforeFiles)
    expect(orderOnly.editorBuffers[first.recordId]).toMatchObject({
      diskOrder: committedTicket,
      committedDiskOrder: committedTicket
    })
    expect(
      'diskOrder' in showEditorBufferView(beforeFiles[0], orderOnly.editorBuffers[first.recordId])
    ).toBe(false)

    // adoptMirroredEditorBuffers preserves diskOrder/committedDiskOrder for unchanged authority.
    const mirrored = makeFile({ id: 'mirrored-1', mirroredFromRuntimeSession: true, isDirty: true })
    const adopted = adoptMirroredEditorBuffers(
      { 'mirrored-1': { isDirty: false, diskOrder: 77, committedDiskOrder: 77 } },
      [mirrored],
      {
        editorBufferIdOf: { 'mirrored-1': 'mirrored-1' },
        editorBufferViews: { 'mirrored-1': ['mirrored-1'] }
      }
    )
    expect(adopted.editorBuffers['mirrored-1']).toMatchObject({
      isDirty: true,
      diskOrder: 77,
      committedDiskOrder: 77
    })

    // Last close drops record; identical-ID reopen gets fresh diskOrder and unset committedDiskOrder.
    useAppStore.setState({ openFiles: [] })
    expect(liveEditorBufferRecord(useAppStore.getState(), fileId)).toBeNull()
    useAppStore.setState({ openFiles: [makeFile()] })
    const reopened = liveEditorBufferRecord(useAppStore.getState(), fileId)!
    expect(reopened.record.diskOrder).toBeGreaterThan(committedTicket)
    expect(reopened.record.committedDiskOrder).toBeUndefined()

    // Adopt and moved-target replacement seed fresh diskOrder and unset committedDiskOrder.
    const adoptedRes = reconcileEditorBufferRecords(
      {
        openFiles: [makeFile({ id: 'target' }), makeFile({ id: 'joining', isDirty: true })],
        editorBuffers: {
          shared: { isDirty: false, diskOrder: 900, committedDiskOrder: 900 },
          joining: { isDirty: true, diskOrder: 5, committedDiskOrder: 5 }
        },
        editorDrafts: { joining: 'dirty' },
        editorBufferIdOf: { target: 'shared', joining: 'joining' },
        editorBufferViews: { shared: ['target'], joining: ['joining'] },
        editorBufferDetached: {},
        editorBufferKept: {}
      },
      () => 'shared'
    )
    expect(adoptedRes.editorBuffers.shared.diskOrder).toBeGreaterThan(reopened.record.diskOrder)
    expect(adoptedRes.editorBuffers.shared.committedDiskOrder).toBeUndefined()

    const movedRes = reconcileEditorBufferRecords(
      {
        openFiles: [makeFile({ id: 'target', isDirty: true }), makeFile({ id: 'moved' })],
        editorBuffers: {
          dest: { isDirty: true, diskOrder: 900, committedDiskOrder: 900 },
          'moved:src': { isDirty: false, diskOrder: 4, committedDiskOrder: 4 }
        },
        editorDrafts: { target: 'unsaved' },
        editorBufferIdOf: { target: 'dest', moved: 'moved:src' },
        editorBufferViews: { dest: ['target'], 'moved:src': ['moved'] },
        editorBufferDetached: {},
        editorBufferKept: {}
      },
      () => 'dest'
    )
    expect(movedRes.editorBuffers.dest.diskOrder).toBeGreaterThan(
      adoptedRes.editorBuffers.shared.diskOrder
    )
    expect(movedRes.editorBuffers.dest.committedDiskOrder).toBeUndefined()

    // Scoped hydration retains kept views' records and mappings but drops replaced workspace keys even for reused IDs.
    const keptFile = makeFile({
      id: 'kept-id',
      worktreeId: wt2,
      filePath: `${root}/kept.md`,
      relativePath: 'kept.md'
    })
    const replacedFile = makeFile({ id: filePath, worktreeId: wt1 })
    const hydrated = buildHydratedEditorSessionState(
      {
        activeRepoId: 'R',
        activeWorktreeId: wt1,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        openFilesByWorktree: {
          [wt1]: [{ filePath, relativePath: 'notes.md', worktreeId: wt1, language: 'markdown' }]
        },
        activeFileIdByWorktree: {},
        activeTabTypeByWorktree: {}
      },
      new Set([wt1, wt2]),
      wt1,
      new Set(),
      {
        current: {
          ...useAppStore.getState(),
          openFiles: [keptFile, replacedFile],
          editorBufferIdOf: { 'kept-id': 'canonical:kept', [filePath]: filePath },
          editorBuffers: {
            'canonical:kept': { isDirty: false, diskOrder: 42, committedDiskOrder: 42 },
            [filePath]: { isDirty: false, diskOrder: 99999, committedDiskOrder: 99999 }
          }
        },
        replaceWorkspaceKeys: new Set([wt1])
      }
    )
    expect(hydrated.state.editorBufferIdOf['kept-id']).toBe('canonical:kept')
    expect(hydrated.state.editorBuffers['canonical:kept']).toEqual({
      isDirty: false,
      diskOrder: 42,
      committedDiskOrder: 42
    })
    expect(hydrated.state.editorBuffers[filePath].diskOrder).not.toBe(99999)
    expect(hydrated.state.editorBuffers[filePath].committedDiskOrder).toBeUndefined()
  })

  it('commits tickets on save settlement (including linked preview), explicit rebaseline, explicit discard, and nonce refreshes', () => {
    const previewId = `${wt1}::preview::${filePath}`
    useAppStore.setState({ openFiles: [], editorDrafts: {} })
    useAppStore.setState({
      openFiles: [
        makeFile({
          isDirty: true,
          externalMutation: 'changed',
          lastKnownDiskSignature: getDiskBaselineSignature('v1')
        }),
        makeFile({
          id: previewId,
          mode: 'markdown-preview',
          markdownPreviewSourceFileId: fileId,
          terminalArtifactGrantId: 'grant-old'
        })
      ],
      editorDrafts: { [fileId]: 'v2' }
    })

    // Save settlement commits one fresh ticket on edit record AND linked private preview record.
    const beforeSaveOrder = liveEditorBufferRecord(useAppStore.getState(), fileId)!.record.diskOrder
    const settled = settleEditorRecordAfterWrite(
      useAppStore,
      [fileId],
      useAppStore.getState().openFiles[0],
      'v2',
      false
    )
    expect(settled.diskOrder).toBeGreaterThan(beforeSaveOrder)
    const editRec = liveEditorBufferRecord(useAppStore.getState(), fileId)!.record
    const previewRec = liveEditorBufferRecord(useAppStore.getState(), previewId)!.record
    expect(editRec.diskOrder).toBe(settled.diskOrder)
    expect(editRec.committedDiskOrder).toBe(settled.diskOrder)
    expect(previewRec.diskOrder).toBe(settled.diskOrder)
    expect(previewRec.committedDiskOrder).toBe(settled.diskOrder)

    // Explicit rebaseline commits both orders atomically.
    const rebased = commitEditorDiskBaseline(fileId, getDiskBaselineSignature('v3'))
    const afterRebase = liveEditorBufferRecord(useAppStore.getState(), fileId)!.record
    expect(afterRebase.diskOrder).toBe(rebased.diskOrder)
    expect(afterRebase.committedDiskOrder).toBe(rebased.diskOrder)

    // Explicit discard invalidates diskOrder (leaving committedDiskOrder alone) before invoking reloadContent.
    useAppStore.getState().markFileDirty(fileId, true)
    useAppStore.getState().setEditorDraft(fileId, 'discard-me')
    let orderDuringReloadCall = 0
    let committedDuringReloadCall: number | undefined
    const reloadContent = vi.fn(() => {
      const rec = liveEditorBufferRecord(useAppStore.getState(), fileId)!.record
      orderDuringReloadCall = rec.diskOrder
      committedDuringReloadCall = rec.committedDiskOrder
    })
    reloadTabContentFromDisk(useAppStore.getState().openFiles[0], reloadContent)
    expect(reloadContent).toHaveBeenCalledWith(expect.objectContaining({ id: fileId }), {
      alreadyInvalidated: true
    })
    expect(orderDuringReloadCall).toBeGreaterThan(rebased.diskOrder)
    expect(committedDuringReloadCall).toBe(rebased.diskOrder)

    // Existing-tab refresh and preview grant refresh use one fresh ticket for both nonce and record.diskOrder.
    const scratch: OpenFileApplyScratch = {
      editorItemFileId: '',
      editorItemTargetGroupId: undefined,
      editorItemIsPreview: false,
      refused: false
    }
    const s = useAppStore.getState()
    const applied = applyOpenFileToState(
      s,
      { filePath, relativePath: 'notes.md', worktreeId: wt1, mode: 'edit', language: 'markdown' },
      { forceContentReload: true },
      scratch
    )
    useAppStore.setState(applied)
    const refreshedTab = useAppStore.getState().openFiles.find((f) => f.id === fileId)!
    const refreshedRec = liveEditorBufferRecord(useAppStore.getState(), fileId)!.record
    expect(refreshedTab.fileContentReloadNonce).toBe(refreshedRec.diskOrder)
    expect(refreshedRec.diskOrder).toBeGreaterThan(orderDuringReloadCall)

    useAppStore.getState().openMarkdownPreview(
      {
        filePath,
        relativePath: 'notes.md',
        worktreeId: wt1,
        language: 'markdown',
        terminalArtifactGrantId: 'grant-new'
      },
      { sourceFileId: fileId }
    )
    const refreshedPreview = useAppStore.getState().openFiles.find((f) => f.id === previewId)!
    const refreshedPreviewRec = liveEditorBufferRecord(useAppStore.getState(), previewId)!.record
    expect(refreshedPreview.fileContentReloadNonce).toBe(refreshedPreviewRec.diskOrder)
    expect(refreshedPreviewRec.committedDiskOrder).toBe(settled.diskOrder)
  })

  it('enforces monotonic pure panel state updates, stale marks, and paired index pruning', () => {
    const s0 = { byId: {}, orderById: {} }
    const s1 = applyOrderedFileContent(s0, fileId, { content: 'v2', isBinary: false }, 11)
    expect(s1.byId[fileId]).toEqual({ content: 'v2', isBinary: false })
    expect(s1.orderById[fileId]).toBe(11)
    expect(applyOrderedFileContent(s1, fileId, { content: 'v1', isBinary: false }, 10)).toBe(s1)
    expect(applyOrderedFileContent(s1, fileId, { content: 'v2', isBinary: false }, 11)).toBe(s1)
    expect(
      applyOrderedFileContent(
        s1,
        fileId,
        { content: 'dirty', isBinary: false },
        12,
        'fill-missing-or-stale'
      )
    ).toBe(s1)
    const sStale = markFileContentsStaleAtOrder(s1, [fileId, 'empty-id'], 14)
    expect(sStale.byId[fileId]?.isStale).toBe(true)
    expect(sStale.byId['empty-id']).toBeUndefined()
    const sSaved = applySavedEditorTextToState(sStale, [fileId], [], 'v3', 15)
    expect(sSaved).toEqual({
      byId: { [fileId]: { content: 'v3', isBinary: false } },
      orderById: { [fileId]: 15 }
    })
    expect(pruneClosedFileContentState(sSaved, new Map())).toEqual({ byId: {}, orderById: {} })
    expect(invalidateEditorBufferRecordForFile(useAppStore.getState(), 'missing')).toBeUndefined()
  })
})
