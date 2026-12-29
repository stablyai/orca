// @vitest-environment happy-dom
// Race / data-loss regression: Ctrl+S on a sleeping WSL or restarted remote host wakes it (G -> G+1
// with new runtimeId); saves hold to that proven runtime while re-pairs, same-revision GUID swaps,
// pending reuse, discards, B->C swaps and zero-arg checks stay strict.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  runtimeEnvironment,
  runtimeStatusEntry
} from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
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
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeConnectionChangedBeforeSendError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { writeRuntimeTerminalArtifactFile } from '@/runtime/files/grants/runtime-terminal-artifact-write'
import { createEditorSaveQueue } from './editor-save-queue'
import type { EditorSaveQueue } from './editor-save-queue-contract'
import { liveEditorSaveWriter } from './editor-save-writer-view'
import { discardEditorGenerations } from '../flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { registerEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { loadEditorBytes, setEditorBytesDraft } from '../bytes/editor-bytes-documents'

const ENV = 'wsl:Ubuntu'
const HOST = `runtime:${encodeURIComponent(ENV)}` as const
const WT_PATH = '/home/dev/app'
const FILE = `${WT_PATH}/note.ts`
const D1 = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0'
const D2 = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'
type Req = {
  method: string
  params?: Record<string, unknown>
  expectedEnvironmentRuntimeId?: string
}

const ok = (result: unknown, runtimeId: string) => ({
  id: '1',
  ok: true,
  result,
  _meta: { runtimeId }
})
const compat = createCompatibleRuntimeStatusResponse
const wt = (path = WT_PATH) =>
  makeWorktree({ id: 'wt', repoId: 'r', path, hostId: HOST, runtimeOwnerEnvironmentId: ENV })
const wake = (rt: string) => (
  advanceRuntimeEnvironmentConnectionGeneration(ENV),
  recordRuntimeEnvironmentRuntimeId(ENV, rt)
)
const wakeOnce = (rt: string) => {
  let done = false
  return () => (!done && ((done = true), wake(rt)), compat(rt))
}
const setWsl = (rev: number, key?: string, d: string | null = D1) =>
  useAppStore.getState().setRuntimeEnvironments([
    publicRuntimeEnvironment({
      id: ENV,
      pairingRevision: rev,
      hostKeyFingerprint: key,
      orcadDeployment: {
        kind: 'wsl',
        distro: 'U',
        ...(d ? { distroId: d } : {}),
        localPort: 1,
        remotePort: 2
      }
    })
  ])

function seedWsl(rt = 'rt-0', rev = 1): void {
  clearRuntimeCompatibilityCache()
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: rev }])
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    runtimeEnvironments: [runtimeEnvironment(ENV, rt, rev)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[ENV, runtimeStatusEntry(rt, true)]]),
    repos: [
      {
        id: 'r',
        path: WT_PATH,
        displayName: 'a',
        badgeColor: '#0',
        addedAt: 1,
        executionHostId: HOST
      }
    ],
    worktreesByRepo: { r: [wt()] }
  })
  recordRuntimeEnvironmentRuntimeId(ENV, rt)
}

function openFile(id: string, base?: string, draft?: string, extra?: Partial<OpenFile>): OpenFile {
  const sig = base === undefined ? undefined : getDiskBaselineSignature(base)
  const file = makeOpenFile({
    id,
    filePath: FILE,
    relativePath: 'note.ts',
    worktreeId: 'wt',
    runtimeEnvironmentId: ENV,
    isDirty: draft !== undefined,
    lastKnownDiskSignature: sig,
    ...extra
  })
  useAppStore.setState((s) => ({
    openFiles: [...s.openFiles, file],
    editorDrafts: draft === undefined ? s.editorDrafts : { ...s.editorDrafts, [id]: draft }
  }))
  return file
}

describe('editor saves waking a sleeping WSL / restarted remote host', () => {
  let queue: EditorSaveQueue
  let track: ReturnType<typeof vi.fn>
  const save = (f: OpenFile, c: string) => queue.queueSave(f, c, 'user')
  const stub = (h: Record<string, (r: Req) => unknown>) =>
    vi.stubGlobal('api', {
      runtimeEnvironments: {
        call: vi.fn(async (r: Req) => {
          const fn = h[r.method] ?? h['*']
          if (!fn) {
            throw new Error(`unexpected ${r.method}`)
          }
          return fn(r)
        })
      },
      telemetryTrack: track
    })
  const hasKey = (k: string) =>
    expect(track).toHaveBeenCalledWith('remote_outcome_observed', { key: k })
  const noKey = (k: string) =>
    expect(track).not.toHaveBeenCalledWith('remote_outcome_observed', { key: k })
  const fmtOn = () => {
    seedWsl()
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/dev'), editorFormatOnSave: true }
    })
  }
  const textOf = (r: Req) => String(r.params?.content ?? '')

  beforeEach(() => {
    seedWsl()
    track = vi.fn()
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

  it('saves 5 KiB text, 2 MiB staged, and binary bytes across wake; checks zero-arg & disk conflict', async () => {
    const t5k = 'a'.repeat(5 * 1024)
    const writes: string[] = []
    stub({
      'status.get': wakeOnce('rt-1'),
      'files.writeIfUnchanged': (r) => (
        expect(r.expectedEnvironmentRuntimeId).toBe('rt-1'),
        writes.push(textOf(r)),
        ok({ ok: true }, 'rt-1')
      )
    })
    expect(await save(openFile('f1', 'old', t5k), t5k)).toBe('written')
    expect([writes, useAppStore.getState().openFiles[0]?.isDirty]).toEqual([[t5k], false])
    hasKey('editor_save_wake_ok')

    seedWsl()
    const big = 'z'.repeat(2 * 1024 * 1024)
    const chunks: Buffer[] = []
    let [commits, aborts, snap] = [0, 0, false]
    stub({
      'status.get': () => compat('rt-2'),
      'files.saveBegin': (r) => (
        expect(r.expectedEnvironmentRuntimeId).toBe('rt-2'),
        ok({ saveId: 's1' }, 'rt-2')
      ),
      'files.saveChunk': (r) => (
        expect(r.expectedEnvironmentRuntimeId).toBe('rt-2'),
        chunks.push(Buffer.from(String(r.params?.contentBase64 ?? ''), 'base64')),
        !snap && ((snap = true), wake('rt-2')),
        ok({}, 'rt-2')
      ),
      'files.saveCommit': () => ((commits += 1), ok({ ok: true }, 'rt-2')),
      'files.saveAbort': () => ((aborts += 1), ok({}, 'rt-2'))
    })
    expect(await save(openFile('f2', 'old', big), big)).toBe('written')
    expect([Buffer.concat(chunks).toString('utf8') === big, commits, aborts]).toEqual([true, 1, 0])

    seedWsl()
    const init = new Uint8Array([1, 2, 3])
    const bin = openFile('fb', undefined, undefined, {
      filePath: `${WT_PATH}/b.xlsx`,
      relativePath: 'b.xlsx'
    })
    loadEditorBytes(
      'fb',
      { bytes: init, fileType: 'xlsx' },
      createHash('sha256').update(init).digest('hex'),
      undefined
    )
    setEditorBytesDraft('fb', { bytes: new Uint8Array(500 * 1024).fill(7), fileType: 'xlsx' })
    const calls: [string, string | undefined][] = []
    stub({
      'status.get': wakeOnce('rt-b'),
      '*': (r) => (calls.push([r.method, r.expectedEnvironmentRuntimeId]), ok({ ok: true }, 'rt-b'))
    })
    expect(await save(bin, '')).toBe('written')
    expect(calls).toEqual([
      ['files.writeBase64Chunk', 'rt-b'],
      ['files.writeBase64Chunk', 'rt-b'],
      ['files.replaceWithUpload', 'rt-b']
    ])

    seedWsl()
    const op = acquireEditorFileOperation(useAppStore.getState, openFile('fs', 'old', 'new'))
    wake('rt-1')
    expect(() => op.assertAuthorityCurrent()).toThrow(getOwnerChangedMessage())

    seedWsl()
    track.mockClear()
    stub({
      'status.get': wakeOnce('rt-1'),
      'files.writeIfUnchanged': () => ok({ ok: false, diskConflict: 'changed' }, 'rt-1')
    })
    expect(await save(openFile('fc', 'old', 'new'), 'new')).toBe('blocked-stale')
    expect(useAppStore.getState().openFiles[0]?.externalMutation).toBe('changed')
    noKey('editor_save_wake_ok')
  })

  it('aborts 2 MiB staged save on pre/mid-upload discard and refuses mid-upload restart', async () => {
    const big = 'd'.repeat(2 * 1024 * 1024)
    const runDiscard = async (id: string, at: 'status.get' | 'files.saveChunk') => {
      const m: string[] = []
      stub({
        '*': (r) => {
          m.push(r.method)
          if (r.method === at) {
            discardEditorGenerations(editorBufferIdOfView(useAppStore.getState(), id), [id])
          }
          if (r.method === 'status.get') {
            return (wake('rt-1'), compat('rt-1'))
          }
          return ok(r.method === 'files.saveBegin' ? { saveId: 's1' } : {}, 'rt-1')
        }
      })
      expect(await save(openFile(id, 'old', big), big)).toBe('written')
      return m
    }
    expect(await runDiscard('fp', 'status.get')).toEqual(['status.get'])
    const mid = await runDiscard('fm', 'files.saveChunk')
    expect([
      mid.includes('files.saveCommit'),
      mid.includes('files.read'),
      mid.includes('files.saveAbort')
    ]).toEqual([false, false, true])
    expect(track).not.toHaveBeenCalled()

    let chunks = 0
    stub({
      'status.get': wakeOnce('rt-1'),
      'files.saveBegin': () => ok({ saveId: 's2' }, 'rt-1'),
      'files.saveChunk': () => ((chunks += 1), wake('rt-other'), ok({}, 'rt-1')),
      '*': () => ok({}, 'rt-other')
    })
    await expect(save(openFile('fr', 'old', big), big)).rejects.toThrow()
    expect(chunks).toBe(1)
    noKey('editor_save_wake_ok')
  })

  it('refuses re-pair, moved dir, same-revision WSL GUID swap, and pending reuse with 0 mutations', async () => {
    const blocked = async (id: string, mutate: () => void, rt = 'rt-1') => {
      let sent = 0
      stub({
        'status.get': () => (mutate(), wake(rt), compat(rt)),
        '*': () => ((sent += 1), ok({ ok: true }, rt))
      })
      await expect(save(openFile(id, 'old', 'new'), 'new')).rejects.toThrow(
        getOwnerChangedMessage()
      )
      expect(sent).toBe(0)
    }
    await blocked('f-rp', () =>
      replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 2, pairingRevision: 2 }], {
        retired: [ENV],
        sameHost: []
      })
    )
    hasKey('editor_save_owner_changed')
    noKey('editor_save_wake_ok')

    seedWsl()
    await blocked('f-mv', () =>
      useAppStore.setState({ worktreesByRepo: { r: [wt('/home/dev/moved')] } })
    )

    seedWsl('rt-0', 2)
    setWsl(2, 'ka', D1)
    await blocked('f-guid', () => (setWsl(2, 'ka', null), setWsl(2, 'ka', D2)), 'rt-x')

    seedWsl('rt-0', 3)
    setWsl(3, 'ko', D1)
    setWsl(4, 'ko', D1)
    await blocked('f-pend', () => (setWsl(5, undefined, D1), setWsl(4, undefined, D1)), 'rt-p')
  })

  it('retains format proof across flush G+1, pins wire IDs, rejects B->C & A!=B, preserves fallback', async () => {
    const envTarget = { kind: 'environment' as const, environmentId: ENV }
    const fmt = (text: string) => ok({ kind: 'formatted', text }, 'rt-b')
    fmtOn()
    let flushes = 0
    const stop = registerEditorFrameFlush('ff', async () => {
      if (++flushes === 2) {
        wake('rt-b')
      }
      return true
    })
    const seen: [string, string | undefined, unknown][] = []
    const rec = (r: Req, res: unknown) => (
      seen.push([r.method, r.expectedEnvironmentRuntimeId, r.params?.content]),
      res
    )
    stub({
      'status.get': () => compat('rt-b'),
      'files.formatText': (r) => rec(r, fmt('fmt-b')),
      'files.writeIfUnchanged': (r) => rec(r, ok({ ok: true }, 'rt-b'))
    })
    try {
      expect(await save(openFile('ff', 'old', 'raw'), 'raw')).toBe('written')
    } finally {
      stop()
    }
    expect(seen).toEqual([
      ['files.formatText', 'rt-b', 'raw'],
      ['files.writeIfUnchanged', 'rt-b', 'fmt-b']
    ])

    fmtOn()
    let phase: 'f' | 'w' = 'f'
    const writes: string[] = []
    stub({
      'status.get': () => {
        const rt = phase === 'f' ? 'rt-b' : 'rt-c'
        return (wake(rt), compat(rt))
      },
      'files.formatText': () => ((phase = 'w'), clearRuntimeCompatibilityCache(ENV), fmt('from-b')),
      '*': (r) => (writes.push(r.method), ok({ ok: true }, 'rt-c'))
    })
    await expect(save(openFile('fs', 'old', 'raw'), 'raw')).rejects.toThrow()
    expect(writes).toEqual([])
    noKey('editor_save_owner_changed')

    fmtOn()
    const fb: string[] = []
    stub({
      'status.get': () => compat('rt-b'),
      'files.formatText': () => ({
        id: 'e',
        ok: false,
        error: { code: 'runtime_error', message: 'fail' }
      }),
      'files.writeIfUnchanged': (r) => (fb.push(textOf(r)), ok({ ok: true }, 'rt-b'))
    })
    expect(await save(openFile('ffb', 'old', 'raw'), 'raw')).toBe('written')
    expect(fb).toEqual(['raw'])

    clearRuntimeCompatibilityCache(ENV)
    const beforeSend = vi.fn()
    stub({ 'status.get': () => compat('rt-b') })
    const bad = callRuntimeRpc(
      envTarget,
      'files.write',
      {},
      { expectedEnvironmentRuntimeId: 'rt-a', beforeSend }
    )
    await expect(bad).rejects.toBeInstanceOf(RuntimeConnectionChangedBeforeSendError)
    expect(beforeSend).not.toHaveBeenCalled()

    clearRuntimeCompatibilityCache(ENV)
    let artPin: string | undefined
    stub({
      'status.get': () => compat('rt-art'),
      'files.writeTerminalArtifact': (r) => (
        (artPin = r.expectedEnvironmentRuntimeId),
        ok({ ok: true }, 'rt-art')
      )
    })
    await writeRuntimeTerminalArtifactFile({
      target: envTarget,
      worktreeId: 'wt',
      absolutePath: '/tmp/a.txt',
      grantId: 'g1',
      content: 'hi'
    })
    expect(artPin).toBe('rt-art')
  })

  it('writes queued Save B after waking Save A and skips discarded queued saves', async () => {
    const run = async (id: string, discard: boolean) => {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      let probes = 0
      const out: string[] = []
      stub({
        'status.get': async () => {
          if (++probes === 1) {
            await gate
            wake('rt-1')
          }
          return compat('rt-1')
        },
        'files.writeIfUnchanged': (r) => (out.push(textOf(r)), ok({ ok: true }, 'rt-1'))
      })
      const a = save(openFile(id, 'init', 'A'), 'A')
      await vi.waitFor(() => expect(probes).toBe(1))
      const st = useAppStore.getState()
      st.setEditorDraft(id, 'B')
      st.markFileDirty(id, true)
      const b = save(useAppStore.getState().openFiles[0]!, 'B')
      if (discard) {
        discardEditorGenerations(editorBufferIdOfView(useAppStore.getState(), id), [id])
      }
      release()
      expect(await Promise.all([a, b])).toEqual(['written', 'written'])
      return out
    }
    expect(await run('fq', false)).toEqual(['A', 'B'])
    seedWsl()
    expect(await run('fqd', true)).toEqual([])
  })

  it('uses O(1) fast path in liveEditorSaveWriter with fallbacks and 0 scans on unrelated failures', async () => {
    const tracked = Array.from({ length: 750 }, (_, j) =>
      makeOpenFile({
        id: `v-${j}`,
        filePath: `${WT_PATH}/f${j}.ts`,
        worktreeId: 'wt',
        runtimeEnvironmentId: ENV
      })
    )
    const src = tracked[0]!
    const pick = (id: string, ids: string[]) =>
      liveEditorSaveWriter(useAppStore.getState(), id, ids, 'user', src)
    const spyFilter = vi.spyOn(tracked, 'filter')
    useAppStore.setState({ openFiles: tracked })
    expect(pick('v-0', ['v-0'])).toBe(src)
    expect(spyFilter).not.toHaveBeenCalled()

    const twin: OpenFile = { ...src, id: 'v-twin' }
    useAppStore.setState({ openFiles: [twin] })
    expect(pick('v-0', ['v-twin'])).toBe(twin)

    const rightDup: OpenFile = { ...src, id: 'v-dup' }
    useAppStore.setState({ openFiles: [{ ...tracked[1]!, id: 'v-dup' }, rightDup] })
    expect(pick('v-dup', ['v-dup'])).toBe(rightDup)

    const csv = openFile('fc', 'a', 'b', { csvPreviewOnly: true })
    const openCopy = useAppStore.getState().openFiles.slice()
    const spyFind = vi.spyOn(openCopy, 'find')
    useAppStore.setState({ openFiles: openCopy })
    stub({})
    const req = save(csv, 'b')
    const before = spyFind.mock.calls.length
    await expect(req).rejects.toThrow('Large CSV previews are read-only.')
    expect(spyFind).toHaveBeenCalledTimes(before)
    expect(track).not.toHaveBeenCalled()
  })
})
