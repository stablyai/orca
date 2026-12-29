// @vitest-environment happy-dom
// Race / data-loss regression: pressing Ctrl+S on a sleeping WSL or restarted remote host wakes it
// (connection generation G -> G+1 with new runtimeId); saves must hold to that proven runtime while
// every owner-change, re-pair, mid-upload discard, different-runtime restart and zero-arg check stays strict.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  recordRuntimeEnvironmentRuntimeId
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { remoteOutcomesEventSchemas } from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import { createEditorSaveQueue } from './editor-save-queue'
import type { EditorSaveQueue } from './editor-save-queue-contract'
import { discardEditorGenerations } from '../flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { loadEditorBytes, setEditorBytesDraft } from '../bytes/editor-bytes-documents'
import { insertRichMarkdownImageFromPath } from '../../rich-markdown/images/rich-markdown-image-insert'
import type { Editor } from '@tiptap/react'

const ENV = 'wsl:Ubuntu'
const HOST = `runtime:${encodeURIComponent(ENV)}` as const
const REPO_ID = 'repo-wsl'
const WT_ID = 'wt-wsl'
const WT_PATH = '/home/dev/app'
const FILE_PATH = `${WT_PATH}/note.ts`
const BIN_PATH = `${WT_PATH}/book.xlsx`
const MD_PATH = `${WT_PATH}/doc.md`

type RpcCall = {
  selector: string
  method: string
  params?: Record<string, unknown>
  expectedEnvironmentRuntimeId?: string
  expectedEnvironmentPairingRevision?: number
}

function seedRemoteWsl(initialRuntimeId = 'runtime-old', pairingRevision = 1): void {
  clearRuntimeCompatibilityCache()
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision }])
  useAppStore.setState(useAppStore.getInitialState(), true)
  const repo = {
    id: REPO_ID,
    path: WT_PATH,
    displayName: 'app',
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: HOST
  }
  const worktree = makeWorktree({
    id: WT_ID,
    repoId: REPO_ID,
    path: WT_PATH,
    hostId: HOST,
    runtimeOwnerEnvironmentId: ENV
  })
  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment(ENV, initialRuntimeId, pairingRevision)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[ENV, runtimeStatusEntry(initialRuntimeId, true)]]),
    repos: [repo],
    worktreesByRepo: { [REPO_ID]: [worktree] }
  })
  recordRuntimeEnvironmentRuntimeId(ENV, initialRuntimeId)
}

function openRemoteFile(
  id: string,
  filePath: string,
  relativePath: string,
  baseline: string | undefined,
  draft?: string
): OpenFile {
  const file: OpenFile = {
    id,
    filePath,
    relativePath,
    worktreeId: WT_ID,
    runtimeEnvironmentId: ENV,
    language: 'typescript',
    isDirty: draft !== undefined,
    mode: 'edit',
    lastKnownDiskSignature: baseline === undefined ? undefined : getDiskBaselineSignature(baseline)
  }
  useAppStore.setState((s) => ({
    openFiles: [...s.openFiles, file],
    editorDrafts: draft === undefined ? s.editorDrafts : { ...s.editorDrafts, [id]: draft }
  }))
  return useAppStore.getState().openFiles.find((f) => f.id === id)!
}

function wakeHostTo(runtimeId: string): void {
  advanceRuntimeEnvironmentConnectionGeneration(ENV)
  recordRuntimeEnvironmentRuntimeId(ENV, runtimeId)
}

describe('editor saves waking a sleeping WSL / restarted remote host', () => {
  let queue: EditorSaveQueue
  let telemetryTrack: ReturnType<typeof vi.fn>

  beforeEach(() => {
    seedRemoteWsl()
    telemetryTrack = vi.fn()
    queue = createEditorSaveQueue(useAppStore)
  })

  afterEach(() => {
    queue.dispose()
    __clearSelfWriteRegistryForTests()
    clearRuntimeCompatibilityCache()
    clearRuntimeEnvironmentConnectionGenerations()
    replaceRuntimeEnvironmentRevisions([])
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.unstubAllGlobals()
  })

  it('saves a 5 KiB text edit on first Ctrl+S across WSL wake and records editor_save_wake_ok', async () => {
    const initial = 'old content\n'
    const updated = 'a'.repeat(5 * 1024)
    const file = openRemoteFile('f-5k', FILE_PATH, 'note.ts', initial, updated)
    const writes: string[] = []
    let woke = false
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        if (!woke) {
          woke = true
          wakeHostTo('runtime-new')
        }
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      if (req.method === 'files.writeIfUnchanged') {
        expect(req.expectedEnvironmentRuntimeId).toBe('runtime-new')
        writes.push(String(req.params?.content ?? ''))
        return { id: 'w', ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-new' } }
      }
      throw new Error(`unexpected ${req.method}`)
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, updated, 'user')).resolves.toBe('written')
    expect(writes).toEqual([updated])
    expect(useAppStore.getState().openFiles.find((f) => f.id === 'f-5k')?.isDirty).toBe(false)
    expect(telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('saves a 2 MiB staged file across wake and delayed mid-chunk status snapshot with 0 saveAbort', async () => {
    const updated = 'z'.repeat(2 * 1024 * 1024)
    const file = openRemoteFile('f-2m', FILE_PATH, 'note.ts', 'before', updated)
    const chunks: Buffer[] = []
    let aborts = 0
    let commits = 0
    let delayedStatusSent = false
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      if (req.method === 'files.saveBegin') {
        expect(req.expectedEnvironmentRuntimeId).toBe('runtime-new')
        return { id: 'b', ok: true, result: { saveId: 's-1' }, _meta: { runtimeId: 'runtime-new' } }
      }
      if (req.method === 'files.saveChunk') {
        expect(req.expectedEnvironmentRuntimeId).toBe('runtime-new')
        chunks.push(Buffer.from(String(req.params?.contentBase64 ?? ''), 'base64'))
        // Simulate delayed status snapshot arriving mid-chunk upload for the same proven runtime.
        if (!delayedStatusSent) {
          delayedStatusSent = true
          wakeHostTo('runtime-new')
        }
        return { id: 'c', ok: true, result: {}, _meta: { runtimeId: 'runtime-new' } }
      }
      if (req.method === 'files.saveCommit') {
        expect(req.expectedEnvironmentRuntimeId).toBe('runtime-new')
        commits += 1
        return { id: 'k', ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-new' } }
      }
      if (req.method === 'files.saveAbort') {
        aborts += 1
        return { id: 'a', ok: true, result: {}, _meta: { runtimeId: 'runtime-new' } }
      }
      throw new Error(`unexpected ${req.method}`)
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, updated, 'user')).resolves.toBe('written')
    expect(Buffer.concat(chunks).toString('utf8')).toBe(updated)
    expect(commits).toBe(1)
    expect(aborts).toBe(0)
    expect(telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('saves binary bytes across wake and pins chunk 0 runtimeId to subsequent chunks and replace', async () => {
    const initialBytes = new Uint8Array([1, 2, 3])
    const editedBytes = new Uint8Array(500 * 1024).fill(7)
    const file = openRemoteFile('f-bin', BIN_PATH, 'book.xlsx', undefined)
    loadEditorBytes(
      'f-bin',
      { bytes: initialBytes, fileType: 'xlsx' },
      createHash('sha256').update(initialBytes).digest('hex'),
      undefined
    )
    setEditorBytesDraft('f-bin', { bytes: editedBytes, fileType: 'xlsx' })
    const methods: { method: string; runtimeId?: string }[] = []
    let woke = false
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        if (!woke) {
          woke = true
          wakeHostTo('runtime-bin')
        }
        return createCompatibleRuntimeStatusResponse('runtime-bin')
      }
      methods.push({ method: req.method, runtimeId: req.expectedEnvironmentRuntimeId })
      return { id: 'ok', ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-bin' } }
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, '', 'user')).resolves.toBe('written')
    expect(methods).toEqual([
      { method: 'files.writeBase64Chunk', runtimeId: 'runtime-bin' },
      { method: 'files.writeBase64Chunk', runtimeId: 'runtime-bin' },
      { method: 'files.replaceWithUpload', runtimeId: 'runtime-bin' }
    ])
    expect(telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('threads provenRuntimeId through rich-markdown image insert across WSL wake', async () => {
    openRemoteFile('f-md', MD_PATH, 'doc.md', '# hi\n')
    let woke = false
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        if (!woke) {
          woke = true
          wakeHostTo('runtime-img')
        }
        return createCompatibleRuntimeStatusResponse('runtime-img')
      }
      if (req.method === 'files.stat') {
        return {
          id: 'e',
          ok: false,
          error: { code: 'not_found', message: 'ENOENT: no such file' }
        }
      }
      if (req.method === 'files.createDir' || req.method === 'files.ensureDropStagingIgnored') {
        return { id: 'd', ok: true, result: {}, _meta: { runtimeId: 'runtime-img' } }
      }
      return { id: 'ok', ok: true, result: { ok: true }, _meta: { runtimeId: 'runtime-img' } }
    })
    vi.stubGlobal('api', {
      runtimeEnvironments: { call },
      fs: {
        stageExternalPathsForRuntimeUpload: vi.fn(async () => ({
          sources: [
            {
              sourcePath: '/local/pic.png',
              name: 'pic.png',
              kind: 'file',
              status: 'staged',
              entries: [
                {
                  kind: 'file',
                  relativePath: '',
                  byteLength: 4,
                  inode: 1,
                  deviceId: 1,
                  modifiedAtMs: 1
                }
              ]
            }
          ]
        })),
        uploadExternalFileToRuntime: vi.fn(async () => ({ ok: true }))
      }
    })
    const insertRun = vi.fn(() => true)
    const chainObj = {
      insertContentAt: vi.fn(() => chainObj),
      setMeta: vi.fn(() => ({ run: insertRun }))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the schema, selection/doc, and chain methods insertRichMarkdownImageFromPath invokes.
    const fakeEditor = {
      schema: { nodes: {} },
      state: { selection: { from: 0, to: 0 }, doc: { content: { size: 0 } } },
      chain: () => chainObj
    } as unknown as Editor

    await insertRichMarkdownImageFromPath({
      editor: fakeEditor,
      filePath: MD_PATH,
      sourcePath: '/local/pic.png',
      worktreeId: WT_ID,
      runtimeEnvironmentId: ENV,
      getInsertionRange: () => ({ from: 0, to: 0, requestOrder: 1 })
    })
    expect(insertRun).toHaveBeenCalledTimes(1)
  })

  it('aborts 2 MiB staged save before uploading any chunks when tab is discarded during wake', async () => {
    const updated = 'd'.repeat(2 * 1024 * 1024)
    const file = openRemoteFile('f-pre-discard', FILE_PATH, 'note.ts', 'before', updated)
    const methods: string[] = []
    const call = vi.fn(async (req: RpcCall) => {
      methods.push(req.method)
      if (req.method === 'status.get') {
        wakeHostTo('runtime-new')
        const recordId = editorBufferIdOfView(useAppStore.getState(), 'f-pre-discard')
        discardEditorGenerations(recordId, ['f-pre-discard'])
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      return {
        id: 'x',
        ok: true,
        result: { saveId: 's-never' },
        _meta: { runtimeId: 'runtime-new' }
      }
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, updated, 'user')).resolves.toBe('written')
    expect(methods).toEqual(['status.get'])
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('aborts 2 MiB staged save before commitSent when discarded mid-upload (no commit, no lost-reply recovery)', async () => {
    const updated = 'm'.repeat(2 * 1024 * 1024)
    const file = openRemoteFile('f-mid-discard', FILE_PATH, 'note.ts', 'before', updated)
    const methods: string[] = []
    const call = vi.fn(async (req: RpcCall) => {
      methods.push(req.method)
      if (req.method === 'status.get') {
        wakeHostTo('runtime-new')
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      if (req.method === 'files.saveBegin') {
        return {
          id: 'b',
          ok: true,
          result: { saveId: 's-mid' },
          _meta: { runtimeId: 'runtime-new' }
        }
      }
      if (req.method === 'files.saveChunk') {
        const recordId = editorBufferIdOfView(useAppStore.getState(), 'f-mid-discard')
        discardEditorGenerations(recordId, ['f-mid-discard'])
        return { id: 'c', ok: true, result: {}, _meta: { runtimeId: 'runtime-new' } }
      }
      return { id: 'ok', ok: true, result: {}, _meta: { runtimeId: 'runtime-new' } }
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, updated, 'user')).resolves.toBe('written')
    expect(methods).not.toContain('files.saveCommit')
    expect(methods).not.toContain('files.read')
    expect(methods).toContain('files.saveAbort')
    expect(telemetryTrack).not.toHaveBeenCalled()
  })

  it('refuses staged save when host restarts to a different runtime mid-upload', async () => {
    const updated = 'r'.repeat(2 * 1024 * 1024)
    const file = openRemoteFile('f-restart', FILE_PATH, 'note.ts', 'before', updated)
    let chunks = 0
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        wakeHostTo('runtime-1')
        return createCompatibleRuntimeStatusResponse('runtime-1')
      }
      if (req.method === 'files.saveBegin') {
        return { id: 'b', ok: true, result: { saveId: 's-r' }, _meta: { runtimeId: 'runtime-1' } }
      }
      if (req.method === 'files.saveChunk') {
        chunks += 1
        // Mid-upload restart to a DIFFERENT runtime must fail closed.
        wakeHostTo('runtime-other')
        return { id: 'c', ok: true, result: {}, _meta: { runtimeId: 'runtime-1' } }
      }
      return { id: 'a', ok: true, result: {}, _meta: { runtimeId: 'runtime-other' } }
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, updated, 'user')).rejects.toThrow()
    expect(chunks).toBe(1)
    expect(telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('refuses save when host is re-paired to a different machine and records editor_save_owner_changed', async () => {
    const file = openRemoteFile('f-repair', FILE_PATH, 'note.ts', 'before', 'after')
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 2, pairingRevision: 2 }], {
          retired: [ENV],
          sameHost: []
        })
        wakeHostTo('runtime-new')
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      throw new Error(`should not send ${req.method}`)
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, 'after', 'user')).rejects.toThrow(getOwnerChangedMessage())
    expect(telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_owner_changed'
    })
    expect(telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('refuses save when worktree ownerDirectory moves during wake and records editor_save_owner_changed', async () => {
    const file = openRemoteFile('f-moved', FILE_PATH, 'note.ts', 'before', 'after')
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        wakeHostTo('runtime-new')
        useAppStore.setState({
          worktreesByRepo: {
            [REPO_ID]: [
              makeWorktree({
                id: WT_ID,
                repoId: REPO_ID,
                path: '/home/dev/moved-app',
                hostId: HOST,
                runtimeOwnerEnvironmentId: ENV
              })
            ]
          }
        })
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      throw new Error(`should not send ${req.method}`)
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, 'after', 'user')).rejects.toThrow(getOwnerChangedMessage())
    expect(telemetryTrack).toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_owner_changed'
    })
    expect(telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('keeps zero-arg operation.assertAuthorityCurrent() strict when generation advances', () => {
    const file = openRemoteFile('f-strict', FILE_PATH, 'note.ts', 'before', 'after')
    const op = acquireEditorFileOperation(useAppStore.getState, file)
    wakeHostTo('runtime-new')
    expect(() => op.assertAuthorityCurrent()).toThrow(getOwnerChangedMessage())
  })

  it('still surfaces disk precondition conflict after waking a sleeping host', async () => {
    const file = openRemoteFile('f-conflict', FILE_PATH, 'note.ts', 'before', 'after')
    const call = vi.fn(async (req: RpcCall) => {
      if (req.method === 'status.get') {
        wakeHostTo('runtime-new')
        return createCompatibleRuntimeStatusResponse('runtime-new')
      }
      if (req.method === 'files.writeIfUnchanged') {
        return {
          id: 'w',
          ok: true,
          result: { ok: false, diskConflict: 'changed' },
          _meta: { runtimeId: 'runtime-new' }
        }
      }
      throw new Error(`unexpected ${req.method}`)
    })
    vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack })

    await expect(queue.queueSave(file, 'after', 'user')).resolves.toBe('blocked-stale')
    expect(
      useAppStore.getState().openFiles.find((f) => f.id === 'f-conflict')?.externalMutation
    ).toBe('changed')
    expect(telemetryTrack).not.toHaveBeenCalledWith('remote_outcome_observed', {
      key: 'editor_save_wake_ok'
    })
  })

  it('registers editor_save_wake_ok and editor_save_owner_changed on remote_outcomes_daily renderer keys', () => {
    expect(
      remoteOutcomesEventSchemas.remote_outcome_observed.safeParse({
        key: 'editor_save_wake_ok'
      }).success
    ).toBe(true)
    expect(
      remoteOutcomesEventSchemas.remote_outcome_observed.safeParse({
        key: 'editor_save_owner_changed'
      }).success
    ).toBe(true)
    expect(
      remoteOutcomesEventSchemas.remote_outcomes_daily.safeParse({
        usage_day: '2026-12-29',
        editor_save_wake_ok: 3,
        editor_save_owner_changed: 1
      }).success
    ).toBe(true)
  })
})
