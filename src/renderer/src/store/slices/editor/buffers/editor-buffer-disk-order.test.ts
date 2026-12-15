// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import {
  adoptMirroredEditorBuffers,
  invalidateEditorBufferRecord,
  invalidateEditorBufferRecordForFile,
  isOrderOnlyEditorBufferWrite,
  liveEditorBufferRecord,
  nextEditorDiskOrder,
  updateEditorBuffer
} from './editor-buffer-record'
import * as reconcileMod from './editor-buffer-reconcile'
import { showEditorBufferView } from './editor-buffer-reconcile-write'
import { buildHydratedEditorSessionState } from '../hydration/hydrated-editor-session-state'
import { applyOpenFileToState } from '../opening/open-file-apply'
import {
  commitEditorDiskBaseline,
  settleEditorRecordAfterWrite
} from '@/components/editor/save/queue/editor-save-rebaseline'
import { reloadTabContentFromDisk } from '@/components/editor/external-changes/ExternalFileChangeBanner'
import {
  applySavedEditorTextToState,
  markFileContentsStaleAtOrder,
  pruneClosedFileContentState
} from '@/components/editor/model-lifetime/buffer-text/editor-buffer-adapter'

const root = '/repo'
const wt1 = 'R::repo-1'
const wt2 = 'R::repo-2'
const filePath = `${root}/notes.md`
const fileId = `${wt1}::${filePath}`
const baseFile = {
  filePath,
  relativePath: 'notes.md',
  worktreeId: wt1,
  mode: 'edit' as const,
  language: 'markdown'
}
const makeFile = (o: Partial<OpenFile> = {}): OpenFile => ({
  id: fileId,
  isDirty: false,
  ...baseFile,
  ...o
})
const makeRec = (isDirty: boolean, diskOrder: number, seedOrder = 1) => ({
  isDirty,
  seedOrder,
  diskOrder,
  committedDiskOrder: diskOrder
})
const recOf = (id: string) => liveEditorBufferRecord(useAppStore.getState(), id)!.record
const tabOf = (id: string) => useAppStore.getState().openFiles.find((f) => f.id === id)!

describe('EditorBufferRecord diskOrder lifecycle, producers, and ordered panel state', () => {
  let initialState: ReturnType<typeof useAppStore.getState>

  beforeEach(() => {
    initialState = useAppStore.getState()
    const repo = {
      id: 'R',
      path: root,
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0,
      executionHostId: 'local' as const,
      connectionId: null
    }
    const wts = [wt1, wt2].map((id) =>
      makeWorktree({ id, repoId: 'R', path: root, hostId: 'local' })
    )
    useAppStore.setState({
      activeWorktreeId: wt1,
      activeWorkspaceExecutionHostId: 'local',
      repos: [repo],
      worktreesByRepo: { R: wts },
      openFiles: [makeFile()],
      editorDrafts: {}
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState(initialState, true)
  })

  it('strips order fields from mirrors, skips reconcile on order-only writes, and reseeds on close/reopen, adopt, move and hydration', () => {
    const first = liveEditorBufferRecord(useAppStore.getState(), fileId)!
    expect(first.record.diskOrder).toBeGreaterThan(0)
    expect([first.record.seedOrder, first.record.committedDiskOrder]).toEqual([
      first.record.diskOrder,
      undefined
    ])
    expect(
      'diskOrder' in useAppStore.getState().openFiles[0] ||
        'seedOrder' in useAppStore.getState().openFiles[0]
    ).toBe(false)

    const beforeFiles = useAppStore.getState().openFiles
    const t1 = nextEditorDiskOrder()
    const orderOnly = updateEditorBuffer(useAppStore.getState(), fileId, {
      diskOrder: t1,
      committedDiskOrder: t1
    })
    expect(orderOnly.openFiles).toBe(beforeFiles)
    expect(
      isOrderOnlyEditorBufferWrite(useAppStore.getState().editorBuffers, orderOnly.editorBuffers)
    ).toBe(true)
    const reconcileSpy = vi.spyOn(reconcileMod, 'reconcileEditorBufferRecords')
    useAppStore.setState((s) => invalidateEditorBufferRecord(s.editorBuffers, first.recordId) ?? s)
    expect(reconcileSpy).not.toHaveBeenCalled()
    const view = showEditorBufferView(beforeFiles[0], orderOnly.editorBuffers[first.recordId])
    expect('diskOrder' in view || 'seedOrder' in view).toBe(false)

    const adopted = adoptMirroredEditorBuffers(
      { m1: makeRec(false, 77, 70) },
      [makeFile({ id: 'm1', mirroredFromRuntimeSession: true, isDirty: true })],
      { editorBufferIdOf: { m1: 'm1' }, editorBufferViews: { m1: ['m1'] } }
    )
    expect(adopted.editorBuffers.m1).toMatchObject({
      isDirty: true,
      seedOrder: 70,
      diskOrder: 77,
      committedDiskOrder: 77
    })

    useAppStore.setState({ openFiles: [] })
    expect(liveEditorBufferRecord(useAppStore.getState(), fileId)).toBeNull()
    useAppStore.setState({ openFiles: [makeFile()] })
    const reopened = recOf(fileId)
    expect(reopened.diskOrder).toBeGreaterThan(t1)
    expect([reopened.seedOrder, reopened.committedDiskOrder]).toEqual([
      reopened.diskOrder,
      undefined
    ])

    const empty = { editorBufferDetached: {}, editorBufferKept: {} }
    const adoptRes = reconcileMod.reconcileEditorBufferRecords(
      {
        ...empty,
        openFiles: [makeFile({ id: 't' }), makeFile({ id: 'j', isDirty: true })],
        editorBuffers: { shared: makeRec(false, 900), j: makeRec(true, 5, 2) },
        editorDrafts: { j: 'dirty' },
        editorBufferIdOf: { t: 'shared', j: 'j' },
        editorBufferViews: { shared: ['t'], j: ['j'] }
      },
      () => 'shared'
    )
    const movedRes = reconcileMod.reconcileEditorBufferRecords(
      {
        ...empty,
        openFiles: [makeFile({ id: 't', isDirty: true }), makeFile({ id: 'm' })],
        editorBuffers: { dest: makeRec(true, 900), 'moved:src': makeRec(false, 4, 2) },
        editorDrafts: { t: 'unsaved' },
        editorBufferIdOf: { t: 'dest', m: 'moved:src' },
        editorBufferViews: { dest: ['t'], 'moved:src': ['m'] }
      },
      () => 'dest'
    )
    expect(adoptRes.editorBuffers.shared.diskOrder).toBeGreaterThan(reopened.diskOrder)
    expect(movedRes.editorBuffers.dest.diskOrder).toBeGreaterThan(
      adoptRes.editorBuffers.shared.diskOrder
    )
    expect([
      adoptRes.editorBuffers.shared.committedDiskOrder,
      movedRes.editorBuffers.dest.committedDiskOrder
    ]).toEqual([undefined, undefined])

    const keptFile = makeFile({
      id: 'kept',
      worktreeId: wt2,
      filePath: `${root}/kept.md`,
      relativePath: 'kept.md'
    })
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
          openFiles: [keptFile, makeFile({ id: filePath, worktreeId: wt1 })],
          editorBufferIdOf: { kept: 'canonical:kept', [filePath]: filePath },
          editorBuffers: {
            'canonical:kept': makeRec(false, 42, 40),
            [filePath]: makeRec(false, 99999, 90)
          }
        },
        replaceWorkspaceKeys: new Set([wt1])
      }
    )
    expect(hydrated.state.editorBufferIdOf.kept).toBe('canonical:kept')
    expect(hydrated.state.editorBuffers['canonical:kept']).toEqual(makeRec(false, 42, 40))
    expect(hydrated.state.editorBuffers[filePath].diskOrder).not.toBe(99999)
    expect(hydrated.state.editorBuffers[filePath].committedDiskOrder).toBeUndefined()
  })

  it('commits tickets on save settlement (including linked preview), rebaseline, discard, nonce refreshes and moved-record alignment', () => {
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
          terminalArtifactGrantId: 'g1'
        })
      ],
      editorDrafts: { [fileId]: 'v2' }
    })

    const beforeSave = recOf(fileId).diskOrder
    const settled = settleEditorRecordAfterWrite(useAppStore, [fileId], tabOf(fileId), 'v2', false)
    expect(settled.diskOrder).toBeGreaterThan(beforeSave)
    expect([recOf(fileId).diskOrder, recOf(fileId).committedDiskOrder]).toEqual([
      settled.diskOrder,
      settled.diskOrder
    ])
    expect([recOf(previewId).diskOrder, recOf(previewId).committedDiskOrder]).toEqual([
      settled.diskOrder,
      settled.diskOrder
    ])

    const rebased = commitEditorDiskBaseline(fileId, getDiskBaselineSignature('v3'))
    expect([recOf(fileId).diskOrder, recOf(fileId).committedDiskOrder]).toEqual([
      rebased.diskOrder,
      rebased.diskOrder
    ])

    useAppStore.getState().markFileDirty(fileId, true)
    useAppStore.getState().setEditorDraft(fileId, 'discard-me')
    let atReload: [number, number | undefined] = [0, undefined]
    const reloadContent = vi.fn(() => {
      atReload = [recOf(fileId).diskOrder, recOf(fileId).committedDiskOrder]
    })
    reloadTabContentFromDisk(tabOf(fileId), reloadContent)
    expect(reloadContent).toHaveBeenCalledWith(expect.objectContaining({ id: fileId }), {
      alreadyInvalidated: true
    })
    expect(atReload[0]).toBeGreaterThan(rebased.diskOrder)
    expect(atReload[1]).toBe(rebased.diskOrder)

    const scratch = () => ({
      editorItemFileId: '',
      editorItemTargetGroupId: undefined,
      editorItemIsPreview: false,
      refused: false
    })
    useAppStore.setState(
      applyOpenFileToState(
        useAppStore.getState(),
        baseFile,
        { forceContentReload: true },
        scratch()
      )
    )
    expect(tabOf(fileId).fileContentReloadNonce).toBe(recOf(fileId).diskOrder)
    expect(recOf(fileId).diskOrder).toBeGreaterThan(atReload[0])
    // Rekeying record identity in the same refresh write keeps fileContentReloadNonce === liveRecord.diskOrder.
    useAppStore.setState(
      applyOpenFileToState(
        useAppStore.getState(),
        { ...baseFile, externalSshTargetId: 'ssh-1' },
        { forceContentReload: true },
        scratch()
      )
    )
    expect(tabOf(fileId).fileContentReloadNonce).toBe(recOf(fileId).diskOrder)

    useAppStore
      .getState()
      .openMarkdownPreview({ ...baseFile, terminalArtifactGrantId: 'g2' }, { sourceFileId: fileId })
    expect(tabOf(previewId).fileContentReloadNonce).toBe(recOf(previewId).diskOrder)
    expect(recOf(previewId).committedDiskOrder).toBe(settled.diskOrder)
  })

  it('enforces monotonic stale/saved state updates and paired index pruning', () => {
    const sStale = markFileContentsStaleAtOrder(
      { byId: { [fileId]: { content: 'v2', isBinary: false } }, orderById: { [fileId]: 11 } },
      [fileId, 'empty-id'],
      14
    )
    const sStale2 = markFileContentsStaleAtOrder(sStale, [fileId], 16)
    const sSaved = applySavedEditorTextToState(sStale2, [fileId], [], 'v3', 17)
    expect(sStale.byId[fileId]?.isStale).toBe(true)
    expect(sStale.byId['empty-id']).toBeUndefined()
    expect(sStale2.byId).toBe(sStale.byId)
    expect(sStale2.orderById[fileId]).toBe(16)
    expect(applySavedEditorTextToState(sStale2, [fileId], [], 'old', 15)).toBe(sStale2)
    expect(sSaved.byId[fileId]?.content).toBe('v3')
    expect(sSaved.orderById[fileId]).toBe(17)
    expect(pruneClosedFileContentState(sSaved, new Map())).toEqual({ byId: {}, orderById: {} })
    expect(invalidateEditorBufferRecordForFile(useAppStore.getState(), 'missing')).toBeUndefined()
  })
})
