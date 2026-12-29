// @vitest-environment happy-dom
// Wake save regressions: text/staged/bytes/format/queued/folder + stale-cache + pinned reads.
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
import { FILE_MUTATION_OWNERSHIP_RUNTIME_CAPABILITY as OWN_CAP } from '#shared/file-access/files-runtime-capabilities'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { getOwnerChangedMessage } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeConnectionChangedBeforeSendError as ChangedErr } from '@/runtime/rpc/calls/runtime-rpc-result'
import { RuntimeConnectionChangedError } from '@/runtime/files/mutations/runtime-file-mutation-rpc'
import { writeRemoteFileIfUnchanged } from '@/runtime/files/mutations/runtime-file-write-disk-precondition'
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
type St = string | ((r: R) => unknown)
const tgt = (environmentId = ENV) => ({ kind: 'environment' as const, environmentId })
const ok = (r: unknown, rt: string) => ({ id: '1', ok: true, result: r, _meta: { runtimeId: rt } })
const okW = (rt = 'rt-b') => ok({ ok: true }, rt)
const fmtOk = (text: string, rt = 'rt-b') => ok({ kind: 'formatted', text }, rt)
const moved = () => {
  const e = { code: CHG, message: ID_ERR }
  return { id: 'e', ok: false, error: e, _meta: { runtimeId: 'rt-b' } }
}
const pin = (r: R) => r.expectedEnvironmentRuntimeId
const txt = (r: R) => String(r.params?.content ?? '')
const wt = (path = WT) =>
  makeWorktree({ id: 'wt', repoId: 'r', path, hostId: HOST, runtimeOwnerEnvironmentId: ENV })
const repo = (id: string, path: string, h: typeof HOST | 'ssh:box' = HOST) =>
  Object.assign({ id, path, displayName: id, badgeColor: '#0', addedAt: 1 }, { executionHostId: h })
const advG = cg.advanceRuntimeEnvironmentConnectionGeneration
const recR = cg.recordRuntimeEnvironmentRuntimeId
const wake = (rt: string) => (advG(ENV), recR(ENV, rt))
const wake1 =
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
const cfg = { ...getDefaultSettings('/home/dev'), editorFormatOnSave: true }
function seed(rt = 'rt-0', o?: { rev?: number; fmt?: boolean; warm?: boolean }): void {
  reset()
  const rev = o?.rev ?? 1
  setRevs([ENV, 'win'].map((id) => ({ id, createdAt: 1, pairingRevision: rev })))
  setState({
    runtimeEnvironments: [lf.runtimeEnvironment(ENV, rt, rev)],
    runtimeEnvironmentCatalogHydrated: true,
    runtimeStatusByEnvironmentId: new Map([[ENV, lf.runtimeStatusEntry(rt, true)]]),
    repos: [repo('r', WT)],
    worktreesByRepo: { r: [wt()] },
    ...(o?.fmt ? { settings: cfg } : {})
  })
  recR(ENV, rt)
  return o?.warm ? cc.markRuntimeEnvironmentCompatible(ENV, compat(rt).result) : undefined
}
const f0 = { filePath: `${WT}/note.ts`, relativePath: 'note.ts', worktreeId: 'wt' }
function openFile(id: string, base?: string, draft?: string, extra?: Record<string, unknown>) {
  const sig = base === undefined ? undefined : sigOf(base)
  const m = { ...f0, id, runtimeEnvironmentId: ENV, isDirty: draft !== undefined, ...extra }
  const f = makeOpenFile({ ...m, lastKnownDiskSignature: sig })
  const d = (s: ReturnType<typeof getState>) =>
    draft === undefined ? s.editorDrafts : { ...s.editorDrafts, [id]: draft }
  return (setState((s) => ({ openFiles: [...s.openFiles, f], editorDrafts: d(s) })), f)
}
const rpc = (o: Opt, id = ENV) => callRuntimeRpc(tgt(id), 'files.write', {}, o)
const rOpt = { refreshStaleCompatibilityOnPinMismatch: true }
let queue: ReturnType<typeof createEditorSaveQueue>
let track: ReturnType<typeof vi.fn>
type S = ReturnType<typeof makeOpenFile>
const save = (f: S, c: string, t: 'user' | 'overwrite' = 'user') => queue.queueSave(f, c, t)
const saveN = (id: string, c = 'new', t?: 'user' | 'overwrite') =>
  save(openFile(id, 'old', c), c, t)
const stub = (st: St, onRpc?: (r: R) => unknown) => {
  const call = vi.fn(async (r: R) =>
    r.method === 'status.get' ? (typeof st === 'string' ? compat(st) : st(r)) : onRpc!(r)
  )
  vi.stubGlobal('api', { runtimeEnvironments: { call }, telemetryTrack: track })
}
const stubF = (st: St, f: (r: R) => unknown, w: (r: R) => unknown) =>
  stub(st, (r) => (r.method === 'files.formatText' ? f(r) : w(r)))
const obs = (key: string, yes = true) =>
  (yes ? expect(track) : expect(track).not).toHaveBeenCalledWith('remote_outcome_observed', { key })
beforeEach(() => ((track = vi.fn()), seed(), (queue = createEditorSaveQueue(useAppStore))))
afterEach(() => (queue.dispose(), clearSelf(), setRevs([]), reset(), vi.unstubAllGlobals()))
it('saves text, staged, and binary across wake and aborts/refuses discard & restart', async () => {
  const [t5k, writes]: [string, string[]] = ['a'.repeat(5 * 1024), []]
  stub(wake1('rt-1'), (r) => (expect(pin(r)).toBe('rt-1'), writes.push(txt(r)), okW('rt-1')))
  const s1 = await saveN('f1', t5k)
  expect([s1, writes, getState().openFiles[0]?.isDirty]).toEqual(['written', [t5k], false])
  obs('editor_save_wake_ok')
  seed()
  const chunks: Buffer[] = []
  let [commits, aborts, snap] = [0, 0, false]
  const stMap: Record<string, (r: R) => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's1' }, 'rt-2'),
    'files.saveChunk': (r) => (
      chunks.push(Buffer.from(String(r.params?.contentBase64 ?? ''), 'base64')),
      !snap && ((snap = true), wake('rt-2')),
      ok({}, 'rt-2')
    ),
    'files.saveCommit': () => (++commits, okW('rt-2')),
    'files.saveAbort': () => (++aborts, ok({}, 'rt-2'))
  }
  stub('rt-2', (r) => (expect(pin(r)).toBe('rt-2'), stMap[r.method]!(r)))
  const [s2, okB] = [await saveN('f2', BIG), Buffer.concat(chunks).toString('utf8') === BIG]
  expect([s2, okB, commits, aborts]).toEqual(['written', true, 1, 0])
  seed()
  const [init, calls]: [Uint8Array<ArrayBuffer>, string[]] = [new Uint8Array([1, 2, 3]), []]
  const bm = { filePath: `${WT}/b.xlsx`, relativePath: 'b.xlsx' }
  const bin = openFile('fb', undefined, undefined, bm)
  const sha = createHash('sha256').update(init).digest('hex')
  loadEditorBytes('fb', { bytes: init, fileType: 'xlsx' }, sha, undefined)
  setEditorBytesDraft('fb', { bytes: new Uint8Array(500 * 1024).fill(7), fileType: 'xlsx' })
  stub(wake1('rt-b'), (r) => (calls.push(`${r.method}:${pin(r)}`), okW('rt-b')))
  const exp = 'files.writeBase64Chunk:rt-b,files.writeBase64Chunk:rt-b,files.replaceWithUpload:rt-b'
  expect([await save(bin, ''), calls.join(',')]).toEqual(['written', exp])
  seed()
  const mid: string[] = []
  const step = (r: R) => (
    mid.push(r.method),
    r.method === 'files.saveChunk' &&
      discardEditorGenerations(editorBufferIdOfView(getState(), 'fm'), ['fm']),
    r.method === 'status.get'
      ? (wake('rt-1'), compat('rt-1'))
      : ok(r.method === 'files.saveBegin' ? { saveId: 's1' } : {}, 'rt-1')
  )
  stub(step, step)
  expect(await saveN('fm', BIG)).toBe('written')
  const res = ['files.saveCommit', 'files.read', 'files.saveAbort'].map((k) => mid.includes(k))
  expect([res, track.mock.calls.length]).toEqual([[false, false, true], 0])
  let nCh = 0
  const rst: Record<string, () => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's2' }, 'rt-1'),
    'files.saveChunk': () => (++nCh, wake('rt-other'), ok({}, 'rt-1'))
  }
  stub(wake1('rt-1'), (r) => (rst[r.method] ? rst[r.method]!() : ok({}, 'rt-other')))
  await expect(saveN('fr', BIG)).rejects.toThrow()
  expect(nCh).toBe(1)
  obs('editor_save_wake_ok', false)
})
it('refuses re-pair/dir/GUID/pending and checks format-on-save proof', async () => {
  const blk = async (id: string, mutate: () => void, rt = 'rt-1') => {
    let sent = 0
    const onSt = () => (mutate(), wake(rt), compat(rt))
    stub(onSt, () => (++sent, okW(rt)))
    await expect(saveN(id)).rejects.toThrow(getOwnerChangedMessage())
    expect(sent).toBe(0)
  }
  const r2 = [{ id: ENV, createdAt: 2, pairingRevision: 2 }]
  await blk('f-rp', () => setRevs(r2, { retired: [ENV], sameHost: [] }))
  obs('editor_save_owner_changed')
  obs('editor_save_wake_ok', false)
  seed('rt-0', { rev: 2 })
  setWsl(2, 'ka', D1)
  await blk('f-guid', () => (setWsl(2, 'ka', null), setWsl(2, 'ka', D2)), 'rt-x')
  seed('rt-0', { rev: 3 })
  setWsl(3, 'ko', D1)
  setWsl(4, 'ko', D1)
  await blk('f-pend', () => (setWsl(5, undefined, D1), setWsl(4, undefined, D1)), 'rt-p')
  seed('rt-0', { fmt: true })
  let [fl, seen]: [number, string[]] = [0, []]
  const stop = registerEditorFrameFlush('ff', async () => (++fl === 2 && wake('rt-b'), true))
  const rec = (r: R, v: unknown) => (seen.push(`${r.method}:${pin(r)}:${txt(r)}`), v)
  const [recF, recW] = [(r: R) => rec(r, fmtOk('fmt-b')), (r: R) => rec(r, okW())]
  stubF('rt-b', recF, recW)
  expect(await saveN('ff', 'raw').finally(stop)).toBe('written')
  expect(seen).toEqual(['files.formatText:rt-b:raw', 'files.writeIfUnchanged:rt-b:fmt-b'])
  seed('rt-0', { fmt: true })
  let [ph, wr]: ['f' | 'w', string[]] = ['f', []]
  const rtOf = () => (ph === 'f' ? 'rt-b' : 'rt-c')
  const swS = () => (wake(rtOf()), compat(rtOf()))
  const swF = () => ((ph = 'w'), cc.clearRuntimeCompatibilityCache(ENV), fmtOk('from-b'))
  stubF(swS, swF, (r) => (wr.push(r.method), okW('rt-c')))
  await expect(saveN('fs', 'raw')).rejects.toThrow()
  expect(wr).toEqual([])
  obs('editor_save_owner_changed', false)
})
it('refreshes stale compat cache once, coalesces bursts, scopes opt-in, shares budget', async () => {
  seed('rt-a', { warm: true })
  let [stC, writes]: [number, string[]] = [0, []]
  const onSt = () => (++stC === 2 && wake('rt-b'), compat('rt-b'))
  stub(onSt, (r) => (writes.push(`${r.method}:${pin(r)}:${txt(r)}`), okW('rt-b')))
  const so = await saveN('fo', 'over', 'overwrite')
  expect([so, stC, writes]).toEqual(['written', 2, ['files.write:rt-b:over']])
  for (const m of [0, 1, 2]) {
    seed('rt-a', { warm: m > 0 })
    let [badSt, badSent, beforeSend] = [0, 0, vi.fn()]
    const stFn = () => (++badSt, compat('rt-b'))
    stub(stFn, () => (++badSent, okW('rt-b')))
    const o: Opt = { expectedEnvironmentRuntimeId: 'rt-wrong', beforeSend, ...(m < 2 ? rOpt : {}) }
    await expect(rpc(o)).rejects.toBeInstanceOf(ChangedErr)
    expect([badSt, badSent, beforeSend.mock.calls.length]).toEqual([m < 2 ? 1 : 0, 0, 0])
  }
  seed('rt-a')
  const { promise: qWait, resolve: relQ } = Promise.withResolvers<unknown>()
  let qP = 0
  const qSt = () => (++qP === 1 ? qWait : compat('rt-b'))
  stub(qSt, () => okW('rt-b'))
  const pq = ensureCompat(ENV, { directSendQueuedAt: 1 })
  const optW: Opt = { expectedEnvironmentRuntimeId: 'rt-wrong', ...rOpt }
  await expect(rpc(optW)).rejects.toBeInstanceOf(ChangedErr)
  relQ(compat('rt-a'))
  await pq
  const burst = async (o: Opt, fn: (r: R) => unknown) => {
    seed('rt-a', { warm: true })
    let p = 0
    stub(async () => (++p, await Promise.resolve(), compat('rt-b')), fn)
    return (await Promise.all(Array.from({ length: 4 }, () => rpc(o))), p)
  }
  const optB: Opt = { expectedEnvironmentRuntimeId: 'rt-b', ...rOpt }
  const pExp = await burst(optB, () => okW('rt-b'))
  const infFn = (r: R) => (pin(r) === 'rt-a' ? moved() : okW('rt-b'))
  const pInf = await burst({ pinCompatibilityRuntimeId: true }, infFn)
  seed('rt-a')
  cc.markRuntimeEnvironmentCompatible(RELAY, compat('rt-a').result)
  let [relP, relW] = [0, 0]
  const relSt = () => (++relP, compat('rt-b'))
  stub(relSt, () => (++relW, moved()))
  await expect(rpc(optB, RELAY)).rejects.toThrow(ID_ERR)
  expect([qP, pExp, pInf, relP, relW]).toEqual([2, 1, 1, 1, 1])
})
it('saves folder child, queues wake saves, handles fallbacks, and pins precondition reads', async () => {
  const [fp, cp] = ['/home/dev/folder', '/home/dev/folder/sub']
  const folders = [makeFolderWorkspace({ id: 'fw', folderPath: fp })]
  const repos = [repo('rs', `${fp}/ssh`, 'ssh:box'), repo('rc', cp)]
  const ex = { worktreeId: 'folder:fw', filePath: `${cp}/note.ts`, relativePath: 'sub/note.ts' }
  const seedFw = (fmt: boolean) => (
    seed('rt-1', { fmt }),
    setState({ folderWorkspaces: folders, repos }),
    openFile('f-fw', 'old', 'new', ex)
  )
  stub('rt-1', () => okW('rt-1'))
  expect(await save(seedFw(false), 'new')).toBe('written')
  let mvW = 0
  const mvFw = [makeFolderWorkspace({ id: 'fw', folderPath: '/home/dev/moved' })]
  const mvF = () => (setState({ folderWorkspaces: mvFw }), fmtOk('fmt', 'rt-1'))
  stubF('rt-1', mvF, () => (++mvW, okW('rt-1')))
  await expect(save(seedFw(true), 'new')).rejects.toThrow(getOwnerChangedMessage())
  expect(mvW).toBe(0)
  seed()
  const { promise: gate, resolve: rel } = Promise.withResolvers<void>()
  let [p, out]: [number, string[]] = [0, []]
  const qS = async () => (++p === 1 ? (await gate, wake('rt-1'), compat('rt-1')) : compat('rt-1'))
  stub(qS, (r) => (out.push(txt(r)), okW('rt-1')))
  const a = save(openFile('fq', 'init', 'A'), 'A')
  await vi.waitFor(() => expect(p).toBe(1))
  getState().setEditorDraft('fq', 'B')
  getState().markFileDirty('fq', true)
  const b = save(getState().openFiles[0]!, 'B')
  rel()
  expect([await Promise.all([a, b]), out]).toEqual([
    ['written', 'written'],
    ['A', 'B']
  ])
  seed()
  const src = openFile('v-0', undefined, undefined, { filePath: `${WT}/v-0.ts` })
  const oth = openFile('v-1', undefined, undefined, { filePath: `${WT}/v-1.ts` })
  const pick = (id: string, ids: string[]) => liveEditorSaveWriter(getState(), id, ids, 'user', src)
  const tw = { ...src, id: 'v-tw' }
  const dup = { ...src, id: 'v-dup' }
  const r0 = pick('v-0', ['v-0'])
  setState({ openFiles: [tw] })
  const r1 = pick('v-0', ['v-tw'])
  setState({ openFiles: [{ ...oth, id: 'v-dup' }, dup] })
  expect([r0, r1, pick('v-dup', ['v-dup'])]).toEqual([src, tw, dup])
  const csv = openFile('fc', 'a', 'b', { csvPreviewOnly: true })
  await expect(save(csv, 'b')).rejects.toThrow('Large CSV previews are read-only.')
  expect(track).not.toHaveBeenCalled()
  const c0 = { target: tgt(), worktreeId: 'wt', worktreePath: WT }
  const ctx = { ...c0, expectedEnvironmentRuntimeId: 'rt-a' }
  const w0 = { worktree: 'wt', relativePath: 'note.ts', content: 'x' }
  const wp = { ...w0, expectedExecutionHostId: 'local' as const }
  const pre = { expectedSignature: sigOf('x') }
  const runP = () => writeRemoteFileIfUnchanged(ctx, f0.filePath, 'x', wp, pre)
  const seen: string[] = []
  const cap = (rt: string) => ok({ ...compat(rt).result, capabilities: [OWN_CAP] }, rt)
  const onR = (rt: string) => (r: R) => (
    seen.push(`${r.method}:${pin(r)}`),
    ok({ content: 'x' }, rt)
  )
  stub(() => cap('rt-b'), onR('rt-b'))
  await expect(runP()).rejects.toBeInstanceOf(RuntimeConnectionChangedError)
  expect(seen).toEqual([])
  seed('rt-a')
  stub(() => cap('rt-a'), onR('rt-a'))
  expect([await runP(), seen]).toEqual([{ ok: true, unchanged: true }, ['files.read:rt-a']])
})
