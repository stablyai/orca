// @vitest-environment happy-dom
// Wake save regressions: text/staged/bytes/format/queued/folder + stale-cache coalescing.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import * as lf from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { publicRuntimeEnvironment as pubEnv } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse as compat } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import * as cc from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { ensureRuntimeEnvironmentCompatible as ensureCompat } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { replaceRuntimeEnvironmentRevisions as setRevs } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import * as cg from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { __clearSelfWriteRegistryForTests as clearSelf } from '@/lib/editor/external-changes/editor-self-write-registry'
import { getDiskBaselineSignature as sigOf } from '#shared/file-write/disk-baseline-signature'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeConnectionChangedBeforeSendError as ChangedErr } from '@/runtime/rpc/calls/runtime-rpc-result'
import { writeRuntimeTerminalArtifactFile } from '@/runtime/files/grants/runtime-terminal-artifact-write'
import { createEditorSaveQueue } from './editor-save-queue'
import { liveEditorSaveWriter } from './editor-save-writer-view'
import { discardEditorGenerations } from '../flush/editor-discard-epoch'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import { registerEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { loadEditorBytes, setEditorBytesDraft } from '../bytes/editor-bytes-documents'

const [ENV, WT, CHG] = ['wsl:Ubuntu', '/home/dev/app', 'runtime_environment_changed']
const [ID_ERR, RELAY] = ['Runtime environment identity changed', 'relayed-wsl:win:wsl%3AUbuntu']
const [HOST, BIG] = [`runtime:${encodeURIComponent(ENV)}` as const, 'z'.repeat(2 * 1024 * 1024)]
const [D1, D2] = ['0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d']
const { getState, setState } = useAppStore
type R = { method: string; params?: Record<string, unknown>; expectedEnvironmentRuntimeId?: string }
type Opt = RuntimeRpcCallOptions
const tgt = (environmentId = ENV) => ({ kind: 'environment' as const, environmentId })
const ok = (r: unknown, rt: string) => ({ id: '1', ok: true, result: r, _meta: { runtimeId: rt } })
const okW = (rt = 'rt-b') => ok({ ok: true }, rt)
const fmtOk = (text: string, rt = 'rt-b') => ok({ kind: 'formatted', text }, rt)
const err = (code: string, message = 'fail') => ({ id: 'e', ok: false, error: { code, message } })
const moved = () => ({ ...err(CHG, ID_ERR), _meta: { runtimeId: 'rt-b' } })
const pin = (r: R) => r.expectedEnvironmentRuntimeId
const txt = (r: R) => String(r.params?.content ?? '')
const wt = (p = WT) =>
  makeWorktree({ id: 'wt', repoId: 'r', path: p, hostId: HOST, runtimeOwnerEnvironmentId: ENV })
const repo = (id: string, path: string, h: typeof HOST | 'ssh:box' = HOST) =>
  Object.assign({ id, path, displayName: id, badgeColor: '#0', addedAt: 1 }, { executionHostId: h })
const wake = (rt: string) => (
  cg.advanceRuntimeEnvironmentConnectionGeneration(ENV),
  cg.recordRuntimeEnvironmentRuntimeId(ENV, rt)
)
const wakeOnce =
  (rt: string, d = 0) =>
  () => (!d++ && wake(rt), compat(rt))
const setWsl = (rev: number, key?: string, d: string | null = D1) => {
  const b = { kind: 'wsl' as const, distro: 'U', localPort: 1, remotePort: 2 }
  const dep = d ? { ...b, distroId: d } : b
  const e = pubEnv({ id: ENV, pairingRevision: rev, hostKeyFingerprint: key, orcadDeployment: dep })
  getState().setRuntimeEnvironments([e])
}
const reset = () => (
  cc.clearRuntimeCompatibilityCache(),
  cg.clearRuntimeEnvironmentConnectionGenerations(),
  track.mockClear(),
  setState(useAppStore.getInitialState(), true)
)
function seed(rt = 'rt-0', o?: { rev?: number; fmt?: boolean; warm?: boolean }): void {
  const rev = o?.rev ?? 1
  reset()
  setRevs([ENV, 'win'].map((id) => ({ id, createdAt: 1, pairingRevision: rev })))
  const cfg = { ...getDefaultSettings('/home/dev'), editorFormatOnSave: true }
  setState({
    runtimeEnvironments: [lf.runtimeEnvironment(ENV, rt, rev)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[ENV, lf.runtimeStatusEntry(rt, true)]]),
    repos: [repo('r', WT)],
    worktreesByRepo: { r: [wt()] },
    ...(o?.fmt ? { settings: cfg } : {})
  })
  cg.recordRuntimeEnvironmentRuntimeId(ENV, rt)
  return o?.warm ? cc.markRuntimeEnvironmentCompatible(ENV, compat(rt).result) : undefined
}
const f0 = { filePath: `${WT}/note.ts`, relativePath: 'note.ts', worktreeId: 'wt' }
function openFile(id: string, base?: string, draft?: string, extra?: Record<string, unknown>) {
  const sig = base === undefined ? undefined : sigOf(base)
  const meta = { ...f0, id, runtimeEnvironmentId: ENV, isDirty: draft !== undefined }
  const f = makeOpenFile({ ...meta, lastKnownDiskSignature: sig, ...extra })
  const d = (s: ReturnType<typeof getState>) =>
    draft === undefined ? s.editorDrafts : { ...s.editorDrafts, [id]: draft }
  setState((s) => ({ openFiles: [...s.openFiles, f], editorDrafts: d(s) }))
  return f
}
const a0 = { target: tgt(), worktreeId: 'wt', absolutePath: '/tmp/a.txt', grantId: 'g1' }
const artWrite = (pinId?: string) =>
  writeRuntimeTerminalArtifactFile({ ...a0, content: 'hi', expectedEnvironmentRuntimeId: pinId })
const rpc = (o: Opt, id = ENV) => callRuntimeRpc(tgt(id), 'files.write', {}, o)
const rOpt = { refreshStaleCompatibilityOnPinMismatch: true }
let queue: ReturnType<typeof createEditorSaveQueue>
let track: ReturnType<typeof vi.fn>
type S = ReturnType<typeof makeOpenFile>
const save = (f: S, c: string, t: 'user' | 'overwrite' = 'user') => queue.queueSave(f, c, t)
const saveNew = (id: string, c = 'new', t?: 'user' | 'overwrite') =>
  save(openFile(id, 'old', c), c, t)
const stub = (st: string | ((r: R) => unknown), onRpc?: (r: R) => unknown) => {
  const call = vi.fn(async (r: R) =>
    r.method === 'status.get' ? (typeof st === 'string' ? compat(st) : st(r)) : onRpc!(r)
  )
  vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack: track })
}
const stubFmt = (st: string | ((r: R) => unknown), f: (r: R) => unknown, w: (r: R) => unknown) =>
  stub(st, (r) => (r.method === 'files.formatText' ? f(r) : w(r)))
const obs = (key: string, yes = true) =>
  (yes ? expect(track) : expect(track).not).toHaveBeenCalledWith('remote_outcome_observed', { key })
beforeEach(() => ((track = vi.fn()), seed(), (queue = createEditorSaveQueue(useAppStore))))
afterEach(() => (queue.dispose(), clearSelf(), setRevs([]), reset(), vi.unstubAllGlobals()))

it('saves 5 KiB text, 2 MiB staged, and binary bytes across wake; checks zero-arg & disk conflict', async () => {
  const [t5k, writes]: [string, string[]] = ['a'.repeat(5 * 1024), []]
  stub(wakeOnce('rt-1'), (r) => (expect(pin(r)).toBe('rt-1'), writes.push(txt(r)), okW('rt-1')))
  const s1 = await saveNew('f1', t5k)
  expect([s1, writes, getState().openFiles[0]?.isDirty]).toEqual(['written', [t5k], false])
  obs('editor_save_wake_ok')
  seed()
  const chunks: Buffer[] = []
  let [commits, aborts, snap] = [0, 0, false]
  const onChunk = (r: R) => (
    chunks.push(Buffer.from(String(r.params?.contentBase64 ?? ''), 'base64')),
    !snap && ((snap = true), wake('rt-2')),
    ok({}, 'rt-2')
  )
  const stMap: Record<string, (r: R) => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's1' }, 'rt-2'),
    'files.saveChunk': onChunk,
    'files.saveCommit': () => ((commits += 1), okW('rt-2')),
    'files.saveAbort': () => ((aborts += 1), ok({}, 'rt-2'))
  }
  stub('rt-2', (r) => (expect(pin(r)).toBe('rt-2'), stMap[r.method]!(r)))
  const s2 = await saveNew('f2', BIG)
  const full = Buffer.concat(chunks).toString('utf8') === BIG
  expect([s2, full, commits, aborts]).toEqual(['written', true, 1, 0])
  seed()
  const init = new Uint8Array([1, 2, 3])
  const calls: string[] = []
  const bMeta = { filePath: `${WT}/b.xlsx`, relativePath: 'b.xlsx' }
  const bin = openFile('fb', undefined, undefined, bMeta)
  const sha = createHash('sha256').update(init).digest('hex')
  loadEditorBytes('fb', { bytes: init, fileType: 'xlsx' }, sha, undefined)
  setEditorBytesDraft('fb', { bytes: new Uint8Array(500 * 1024).fill(7), fileType: 'xlsx' })
  stub(wakeOnce('rt-b'), (r) => (calls.push(`${r.method}:${pin(r)}`), okW('rt-b')))
  const exp = 'files.writeBase64Chunk:rt-b,files.writeBase64Chunk:rt-b,files.replaceWithUpload:rt-b'
  expect([await save(bin, ''), calls.join(',')]).toEqual(['written', exp])
  seed()
  const op = acquireEditorFileOperation(getState, openFile('fs', 'old', 'new'))
  wake('rt-1')
  expect(() => op.assertAuthorityCurrent()).toThrow(getOwnerChangedMessage())
  seed()
  stub(wakeOnce('rt-1'), () => ok({ ok: false, diskConflict: 'changed' }, 'rt-1'))
  const sc = await saveNew('fc')
  expect([sc, getState().openFiles[0]?.externalMutation]).toEqual(['blocked-stale', 'changed'])
  obs('editor_save_wake_ok', false)
})
it('aborts 2 MiB staged save on pre/mid-upload discard and refuses mid-upload restart', async () => {
  const runDiscard = async (id: string, at: 'status.get' | 'files.saveChunk') => {
    const m: string[] = []
    const step = (r: R) => (
      m.push(r.method),
      r.method === at && discardEditorGenerations(editorBufferIdOfView(getState(), id), [id]),
      r.method === 'status.get'
        ? (wake('rt-1'), compat('rt-1'))
        : ok(r.method === 'files.saveBegin' ? { saveId: 's1' } : {}, 'rt-1')
    )
    stub(step, step)
    return (expect(await saveNew(id, BIG)).toBe('written'), m)
  }
  const pre = await runDiscard('fp', 'status.get')
  const mid = await runDiscard('fm', 'files.saveChunk')
  const res = ['files.saveCommit', 'files.read', 'files.saveAbort'].map((k) => mid.includes(k))
  expect([pre, res, track.mock.calls.length]).toEqual([['status.get'], [false, false, true], 0])
  let chunks = 0
  const rst: Record<string, () => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's2' }, 'rt-1'),
    'files.saveChunk': () => ((chunks += 1), wake('rt-other'), ok({}, 'rt-1'))
  }
  stub(wakeOnce('rt-1'), (r) => (rst[r.method] ? rst[r.method]!() : ok({}, 'rt-other')))
  await expect(saveNew('fr', BIG)).rejects.toThrow()
  expect(chunks).toBe(1)
  obs('editor_save_wake_ok', false)
})
it('refuses re-pair, moved dir, same-revision WSL GUID swap, and pending reuse with 0 mutations', async () => {
  const blocked = async (id: string, mutate: () => void, rt = 'rt-1') => {
    let sent = 0
    const onSt = () => (mutate(), wake(rt), compat(rt))
    stub(onSt, () => ((sent += 1), okW(rt)))
    await expect(saveNew(id)).rejects.toThrow(getOwnerChangedMessage())
    expect(sent).toBe(0)
  }
  const r2 = [{ id: ENV, createdAt: 2, pairingRevision: 2 }]
  await blocked('f-rp', () => setRevs(r2, { retired: [ENV], sameHost: [] }))
  obs('editor_save_owner_changed')
  obs('editor_save_wake_ok', false)
  seed()
  await blocked('f-mv', () => setState({ worktreesByRepo: { r: [wt('/home/dev/moved')] } }))
  seed('rt-0', { rev: 2 })
  setWsl(2, 'ka', D1)
  await blocked('f-guid', () => (setWsl(2, 'ka', null), setWsl(2, 'ka', D2)), 'rt-x')
  seed('rt-0', { rev: 3 })
  setWsl(3, 'ko', D1)
  setWsl(4, 'ko', D1)
  await blocked('f-pend', () => (setWsl(5, undefined, D1), setWsl(4, undefined, D1)), 'rt-p')
})
it('retains format proof across flush G+1, rejects B->C swap, and preserves formatter fallback', async () => {
  seed('rt-0', { fmt: true })
  let [flushes, seen]: [number, string[]] = [0, []]
  const stop = registerEditorFrameFlush('ff', async () => (++flushes === 2 && wake('rt-b'), true))
  const rec = (r: R, res: unknown) => (seen.push(`${r.method}:${pin(r)}:${txt(r)}`), res)
  const [recF, recW] = [(r: R) => rec(r, fmtOk('fmt-b')), (r: R) => rec(r, okW())]
  stubFmt('rt-b', recF, recW)
  expect(await saveNew('ff', 'raw').finally(stop)).toBe('written')
  expect(seen).toEqual(['files.formatText:rt-b:raw', 'files.writeIfUnchanged:rt-b:fmt-b'])
  seed('rt-0', { fmt: true })
  let [phase, writes]: ['f' | 'w', string[]] = ['f', []]
  const rtOf = () => (phase === 'f' ? 'rt-b' : 'rt-c')
  const onSwapF = () => ((phase = 'w'), cc.clearRuntimeCompatibilityCache(ENV), fmtOk('from-b'))
  const onSwapSt = () => (wake(rtOf()), compat(rtOf()))
  stubFmt(onSwapSt, onSwapF, (r) => (writes.push(r.method), okW('rt-c')))
  await expect(saveNew('fs', 'raw')).rejects.toThrow()
  expect(writes).toEqual([])
  obs('editor_save_owner_changed', false)
  seed('rt-0', { fmt: true })
  let [fmtCalls, fb]: [number, string[]] = [0, []]
  const failFmt = () => ((fmtCalls += 1), err('runtime_error'))
  stubFmt('rt-b', failFmt, (r) => (fb.push(txt(r)), okW()))
  expect([await saveNew('ffb', 'raw'), fmtCalls, fb]).toEqual(['written', 1, ['raw']])
})
it('refreshes stale compat cache once for Overwrite, coalesces bursts, scopes opt-in, and shares relayed budget', async () => {
  seed('rt-a', { warm: true })
  let [statusCalls, writes]: [number, string[]] = [0, []]
  const onSt = () => (++statusCalls === 2 && wake('rt-b'), compat('rt-b'))
  stub(onSt, (r) => (writes.push(`${r.method}:${pin(r)}:${txt(r)}`), okW('rt-b')))
  const so = await saveNew('fo', 'over', 'overwrite')
  expect([so, statusCalls, writes]).toEqual(['written', 2, ['files.write:rt-b:over']])
  for (const m of [0, 1, 2]) {
    seed('rt-a', { warm: m > 0 })
    let [badSt, badSent, beforeSend] = [0, 0, vi.fn()]
    const stFn = () => ((badSt += 1), compat('rt-b'))
    stub(stFn, () => ((badSent += 1), okW('rt-b')))
    const o: Opt = { expectedEnvironmentRuntimeId: 'rt-wrong', beforeSend, ...(m < 2 ? rOpt : {}) }
    await expect(rpc(o)).rejects.toBeInstanceOf(ChangedErr)
    expect([badSt, badSent, beforeSend.mock.calls.length]).toEqual([m < 2 ? 1 : 0, 0, 0])
  }
  seed('rt-a')
  const { promise: qWait, resolve: releaseQ } = Promise.withResolvers<unknown>()
  let qProbes = 0
  const qSt = () => (++qProbes === 1 ? qWait : compat('rt-b'))
  stub(qSt, () => okW('rt-b'))
  const pendingQ = ensureCompat(ENV, { directSendQueuedAt: 1 })
  const optW: Opt = { expectedEnvironmentRuntimeId: 'rt-wrong', ...rOpt }
  await expect(rpc(optW)).rejects.toBeInstanceOf(ChangedErr)
  releaseQ(compat('rt-a'))
  await pendingQ
  const burst = async (o: Opt, fn: (r: R) => unknown) => {
    seed('rt-a', { warm: true })
    let probes = 0
    const st = async () => ((probes += 1), await Promise.resolve(), compat('rt-b'))
    stub(st, fn)
    return (await Promise.all(Array.from({ length: 4 }, () => rpc(o))), probes)
  }
  const optB: Opt = { expectedEnvironmentRuntimeId: 'rt-b', ...rOpt }
  const pExp = await burst(optB, () => okW('rt-b'))
  const infFn = (r: R) => (pin(r) === 'rt-a' ? moved() : okW('rt-b'))
  const pInf = await burst({ pinCompatibilityRuntimeId: true }, infFn)
  seed('rt-a')
  cc.markRuntimeEnvironmentCompatible(RELAY, compat('rt-a').result)
  let [relP, relW] = [0, 0]
  const relSt = () => ((relP += 1), compat('rt-b'))
  stub(relSt, () => ((relW += 1), moved()))
  await expect(rpc(optB, RELAY)).rejects.toThrow(ID_ERR)
  expect([qProbes, pExp, pInf, relP, relW]).toEqual([2, 1, 1, 1, 1])
  type P = (string | undefined)[]
  const [fmtPins, artPins, expPins, fWrites]: [P, P, P, string[]] = [[], [], [], []]
  const retryA = (pins: P, next: unknown) => (r: R) => (
    pins.push(pin(r)),
    pin(r) === 'rt-a' ? (wake('rt-b'), moved()) : next
  )
  seed('rt-a', { fmt: true, warm: true })
  const recInf = (r: R) => (fWrites.push(`${pin(r)}:${txt(r)}`), okW())
  stubFmt('rt-b', retryA(fmtPins, fmtOk('fmt-b')), recInf)
  const sf = await saveNew('f-inf', 'raw')
  seed('rt-a', { warm: true })
  stub('rt-b', retryA(artPins, okW()))
  await artWrite()
  seed('rt-a', { warm: true })
  stub('rt-b', (r) => (expPins.push(pin(r)), moved()))
  await expect(artWrite('rt-a')).rejects.toThrow(ID_ERR)
  expect([sf, fmtPins, fWrites]).toEqual(['written', ['rt-a', 'rt-b'], ['rt-b:fmt-b']])
  expect([artPins, expPins]).toEqual([['rt-a', 'rt-b'], ['rt-a']])
})
it('validates folder workspace once on no-transform save and refuses folder move during async format', async () => {
  const [fp, cp] = ['/home/dev/folder', '/home/dev/folder/sub']
  const folders = [makeFolderWorkspace({ id: 'fw', folderPath: fp })]
  const repos = [repo('rs', `${fp}/ssh`, 'ssh:box'), repo('rc', cp)]
  const extra = { worktreeId: 'folder:fw', filePath: `${cp}/note.ts`, relativePath: 'sub/note.ts' }
  const seedFw = (fmt: boolean) => (
    seed('rt-1', { fmt }),
    setState({ folderWorkspaces: folders, repos }),
    openFile('f-fw', 'old', 'new', extra)
  )
  const [f1, spy] = [seedFw(false), vi.spyOn(folders, 'filter')]
  let [preSend, movedWrites] = [-1, 0]
  const onF1 = () => ((preSend = spy.mock.calls.length), compat('rt-1'))
  stub(onF1, () => okW('rt-1'))
  const p1 = save(f1, 'new')
  spy.mockClear()
  expect([await p1, preSend]).toEqual(['written', 2])
  const f2 = seedFw(true)
  const mvFw = [makeFolderWorkspace({ id: 'fw', folderPath: '/home/dev/moved' })]
  const mvFmt = () => (setState({ folderWorkspaces: mvFw }), fmtOk('fmt', 'rt-1'))
  stubFmt('rt-1', mvFmt, () => ((movedWrites += 1), okW('rt-1')))
  await expect(save(f2, 'new')).rejects.toThrow(getOwnerChangedMessage())
  expect(movedWrites).toBe(0)
})
it('writes queued Save B after waking Save A and skips discarded queued saves', async () => {
  const run = async (id: string, discard: boolean) => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>()
    let [p, out]: [number, string[]] = [0, []]
    const onSt = async () =>
      ++p === 1 ? (await gate, wake('rt-1'), compat('rt-1')) : compat('rt-1')
    stub(onSt, (r) => (out.push(txt(r)), okW('rt-1')))
    const a = save(openFile(id, 'init', 'A'), 'A')
    await vi.waitFor(() => expect(p).toBe(1))
    getState().setEditorDraft(id, 'B')
    getState().markFileDirty(id, true)
    const b = save(getState().openFiles[0]!, 'B')
    if (discard) {
      discardEditorGenerations(editorBufferIdOfView(getState(), id), [id])
    }
    release()
    return (expect(await Promise.all([a, b])).toEqual(['written', 'written']), out)
  }
  const q1 = await run('fq', false)
  seed()
  expect([q1, await run('fqd', true)]).toEqual([['A', 'B'], []])
})
it('uses O(1) fast path in liveEditorSaveWriter with fallbacks and 0 scans on unrelated failures', async () => {
  const mk = (_: unknown, j: number) =>
    makeOpenFile({ ...f0, id: `v-${j}`, filePath: `${WT}/f${j}.ts`, runtimeEnvironmentId: ENV })
  const tracked = Array.from({ length: 750 }, mk)
  const [src, spyFilter] = [tracked[0]!, vi.spyOn(tracked, 'filter')]
  const pick = (id: string, ids: string[]) => liveEditorSaveWriter(getState(), id, ids, 'user', src)
  setState({ openFiles: tracked })
  const r0 = [pick('v-0', ['v-0']) === src, spyFilter.mock.calls.length]
  const [twin, dup] = [
    { ...src, id: 'v-twin' },
    { ...src, id: 'v-dup' }
  ]
  setState({ openFiles: [twin] })
  const r1 = pick('v-0', ['v-twin'])
  setState({ openFiles: [{ ...tracked[1]!, id: 'v-dup' }, dup] })
  expect([r0, r1, pick('v-dup', ['v-dup'])]).toEqual([[true, 0], twin, dup])
  const csv = openFile('fc', 'a', 'b', { csvPreviewOnly: true })
  const spyFind = vi.spyOn(getState().openFiles, 'find')
  stub('rt-1')
  const [req, before] = [save(csv, 'b'), spyFind.mock.calls.length]
  await expect(req).rejects.toThrow('Large CSV previews are read-only.')
  expect([spyFind.mock.calls.length, track.mock.calls.length]).toEqual([before, 0])
})
