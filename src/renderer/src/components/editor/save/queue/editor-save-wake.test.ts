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
import { acquireEditorFileOperation as acqOp } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { getOwnerChangedMessage as ownerMsg } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { callRuntimeRpc, type RuntimeRpcCallOptions } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeConnectionChangedBeforeSendError as ChangedErr } from '@/runtime/rpc/calls/runtime-rpc-result'
import { RuntimeConnectionChangedError as ConnErr } from '@/runtime/files/mutations/runtime-file-mutation-rpc'
import { writeRemoteFileIfUnchanged as writeUnchanged } from '@/runtime/files/mutations/runtime-file-write-disk-precondition'
import { writeRuntimeTerminalArtifactFile as writeArt } from '@/runtime/files/grants/runtime-terminal-artifact-write'
import * as rc from '@/runtime/files/reads/runtime-file-read-client'
import { createEditorSaveQueue } from './editor-save-queue'
import { liveEditorSaveWriter } from './editor-save-writer-view'
import { discardEditorGenerations as discardGen } from '../flush/editor-discard-epoch'
import { editorBufferIdOfView as bufId } from '@/store/slices/editor/buffers/editor-buffer-views'
import { registerEditorFrameFlush as regFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { loadEditorBytes, setEditorBytesDraft } from '../bytes/editor-bytes-documents'
const [ENV, WT, CHG] = ['wsl:Ubuntu', '/home/dev/app', 'runtime_environment_changed']
const [ID_ERR, RELAY] = ['Runtime environment identity changed', 'relayed-wsl:win:wsl%3AUbuntu']
const [HOST, BIG] = [`runtime:${encodeURIComponent(ENV)}` as const, 'z'.repeat(2 * 1024 * 1024)]
const [D1, D2] = ['0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d']
const { getState, setState } = useAppStore
type R = { method: string; params?: Record<string, unknown>; expectedEnvironmentRuntimeId?: string }
type St = string | ((r: R) => unknown)
type SeedO = { rev?: number; fmt?: boolean; warm?: boolean; fs?: Record<string, unknown> }
const tgt = (environmentId = ENV) => ({ kind: 'environment' as const, environmentId })
const ok = (r: unknown, rt: string) => ({ id: '1', ok: true, result: r, _meta: { runtimeId: rt } })
const okW = (rt = 'rt-b') => ok({ ok: true }, rt)
const fmtOk = (text: string, rt = 'rt-b') => ok({ kind: 'formatted', text }, rt)
const err = (code: string, message = 'fail') => ({ id: 'e', ok: false, error: { code, message } })
const moved = () => ({ ...err(CHG, ID_ERR), _meta: { runtimeId: 'rt-b' } })
const pin = (r: R) => r.expectedEnvironmentRuntimeId
const txt = (r: R) => String(r.params?.content ?? '')
const tag = (r: R) => `${r.method}:${pin(r)}`
const wt = (p = WT) =>
  makeWorktree({ id: 'wt', repoId: 'r', path: p, hostId: HOST, runtimeOwnerEnvironmentId: ENV })
const repo = (id: string, path: string, h: typeof HOST | 'ssh:box' = HOST) =>
  Object.assign({ id, path, displayName: id, badgeColor: '#0', addedAt: 1 }, { executionHostId: h })
const recR = cg.recordRuntimeEnvironmentRuntimeId
const wake = (rt: string) => (cg.advanceRuntimeEnvironmentConnectionGeneration(ENV), recR(ENV, rt))
let w1 = 0
const wake1 = (rt: string) => ((w1 = 0), () => (!w1++ && wake(rt), compat(rt)))
const wslB = { kind: 'wsl' as const, distro: 'U', localPort: 1, remotePort: 2 }
const setWsl = (rev: number, key?: string, d: string | null = D1) => {
  const dep = d ? { ...wslB, distroId: d } : wslB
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
function seed(rt = 'rt-0', o?: SeedO): void {
  const rev = (reset(), o?.rev ?? 1)
  setRevs([ENV, 'win'].map((id) => ({ id, createdAt: 1, pairingRevision: rev })))
  const s1 = { runtimeEnvironments: [lf.runtimeEnvironment(ENV, rt, rev)], repos: [repo('r', WT)] }
  const s2 = { runtimeStatusByEnvironmentId: new Map([[ENV, lf.runtimeStatusEntry(rt, true)]]) }
  const s3 = { runtimeEnvironmentCatalogHydrated: true, worktreesByRepo: { r: [wt()] } }
  setState({ ...s1, ...s2, ...s3, ...(o?.fmt ? { settings: cfg } : {}) })
  return (recR(ENV, rt), o?.warm ? cc.markRuntimeEnvironmentCompatible(ENV, compat(rt).result) : U)
}
const f0 = { filePath: `${WT}/note.ts`, relativePath: 'note.ts', worktreeId: 'wt' }
const of0 = () => getState().openFiles[0]
function openFile(id: string, base?: string, draft?: string, extra?: Record<string, unknown>) {
  const m = { ...f0, id, runtimeEnvironmentId: ENV, isDirty: draft !== undefined, ...extra }
  const f = makeOpenFile({ ...m, lastKnownDiskSignature: base ? sigOf(base) : undefined })
  const d = (e: Record<string, string>) => (draft === undefined ? e : { ...e, [id]: draft })
  return (setState((s) => ({ openFiles: [...s.openFiles, f], editorDrafts: d(s.editorDrafts) })), f)
}
const [U, w0, fmtO] = [undefined, { warm: true }, { fmt: true }]
const rOpt = { refreshStaleCompatibilityOnPinMismatch: true }
const pinO = (id?: string, ex?: object) => ({ expectedEnvironmentRuntimeId: id, ...ex })
const a0 = { target: tgt(), worktreeId: 'wt', absolutePath: '/tmp/a.txt', grantId: 'g1' }
const artWrite = (id?: string) => writeArt({ ...a0, content: 'hi', ...pinO(id) })
const rpc = (o: RuntimeRpcCallOptions, id = ENV) => callRuntimeRpc(tgt(id), 'files.write', {}, o)
let queue: ReturnType<typeof createEditorSaveQueue>
let track: ReturnType<typeof vi.fn>
type S = ReturnType<typeof makeOpenFile>
const save = (f: S, c: string, t: 'user' | 'overwrite' = 'user') => queue.queueSave(f, c, t)
const saveN = (id: string, c = 'new') => save(openFile(id, 'old', c), c)
const stub = (st: St, onRpc?: (r: R) => unknown, rt?: string, o?: SeedO) => {
  const stR = (r: R) => (typeof st === 'string' ? compat(st) : st(r))
  const call = vi.fn(async (r: R) => (r.method === 'status.get' ? stR(r) : onRpc!(r)))
  const api = { runtimeEnvironments: { call }, telemetryTrack: track, ...(o?.fs && { fs: o.fs }) }
  return (rt !== undefined && seed(rt, o), vi.stubGlobal('api', api))
}
const stubF = (st: St, f: (r: R) => unknown, w: (r: R) => unknown, rt?: string, o?: SeedO) =>
  stub(st, (r) => (r.method === 'files.formatText' ? f(r) : w(r)), rt, o)
const obs = (key: string, yes = true) =>
  (yes ? expect(track) : expect(track).not).toHaveBeenCalledWith('remote_outcome_observed', { key })
beforeEach(() => ((track = vi.fn()), seed(), (queue = createEditorSaveQueue(useAppStore))))
afterEach(() => (queue.dispose(), clearSelf(), setRevs([]), reset(), vi.unstubAllGlobals()))
it('saves text, staged, and binary across wake; checks zero-arg, conflict, discard & restart', async () => {
  const [t5k, writes]: [string, string[]] = ['a'.repeat(5 * 1024), []]
  stub(wake1('rt-1'), (r) => (expect(pin(r)).toBe('rt-1'), writes.push(txt(r)), okW('rt-1')))
  expect([await saveN('f1', t5k), writes, of0()?.isDirty]).toEqual(['written', [t5k], false])
  obs('editor_save_wake_ok')
  const [ch, st]: [Buffer[], [number, number, boolean]] = [[], [0, 0, false]]
  const b64 = (r: R) => Buffer.from(String(r.params?.contentBase64 ?? ''), 'base64')
  const onCh = (r: R) => (ch.push(b64(r)), !st[2] && ((st[2] = true), wake('rt-2')), ok({}, 'rt-2'))
  const stMap: Record<string, (r: R) => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's1' }, 'rt-2'),
    'files.saveChunk': onCh,
    'files.saveCommit': () => (++st[0], okW('rt-2')),
    'files.saveAbort': () => (++st[1], ok({}, 'rt-2'))
  }
  stub('rt-2', (r) => (expect(pin(r)).toBe('rt-2'), stMap[r.method]!(r)), 'rt-0')
  const [s2, okB] = [await saveN('f2', BIG), Buffer.concat(ch).toString('utf8') === BIG]
  expect([s2, okB, st[0], st[1]]).toEqual(['written', true, 1, 0])
  const [init, calls]: [Uint8Array<ArrayBuffer>, string[]] = [new Uint8Array([1, 2, 3]), []]
  stub(wake1('rt-b'), (r) => (calls.push(tag(r)), okW('rt-b')), 'rt-0')
  const bin = openFile('fb', U, U, { filePath: `${WT}/b.xlsx`, relativePath: 'b.xlsx' })
  const sha = createHash('sha256').update(init).digest('hex')
  loadEditorBytes('fb', { bytes: init, fileType: 'xlsx' }, sha, U)
  setEditorBytesDraft('fb', { bytes: new Uint8Array(500 * 1024).fill(7), fileType: 'xlsx' })
  const exp = 'files.writeBase64Chunk:rt-b,files.writeBase64Chunk:rt-b,files.replaceWithUpload:rt-b'
  expect([await save(bin, ''), calls.join(',')]).toEqual(['written', exp])
  const op = (seed(), acqOp(getState, openFile('fs0', 'old', 'new')))
  expect(() => (wake('rt-1'), op.assertAuthorityCurrent())).toThrow(ownerMsg())
  stub(wake1('rt-1'), () => ok({ ok: false, diskConflict: 'changed' }, 'rt-1'), 'rt-0')
  expect([await saveN('fc0'), of0()?.externalMutation]).toEqual(['blocked-stale', 'changed'])
  obs('editor_save_wake_ok', false)
  const runD = async (id: string, at: 'status.get' | 'files.saveChunk') => {
    const m: string[] = []
    const okR = (r: R) => ok(r.method === 'files.saveBegin' ? { saveId: 's1' } : {}, 'rt-1')
    const step = (r: R) => (
      m.push(r.method),
      r.method === at && discardGen(bufId(getState(), id), [id]),
      r.method === 'status.get' ? (wake('rt-1'), compat('rt-1')) : okR(r)
    )
    return (stub(step, step, 'rt-0'), expect(await saveN(id, BIG)).toBe('written'), m)
  }
  const [pre, mid] = [await runD('fp', 'status.get'), await runD('fm', 'files.saveChunk')]
  const res = ['files.saveCommit', 'files.read', 'files.saveAbort'].map((k) => mid.includes(k))
  expect([pre, res, track.mock.calls.length]).toEqual([['status.get'], [false, false, true], 0])
  let nCh = 0
  const onRst: Record<string, () => unknown> = {
    'files.saveBegin': () => ok({ saveId: 's2' }, 'rt-1'),
    'files.saveChunk': () => (++nCh, wake('rt-other'), ok({}, 'rt-1'))
  }
  stub(wake1('rt-1'), (r) => (onRst[r.method] ? onRst[r.method]!() : ok({}, 'rt-other')))
  await expect(saveN('fr', BIG)).rejects.toThrow()
  expect((obs('editor_save_wake_ok', false), nCh)).toBe(1)
})
it('refuses re-pair/dir/GUID/pending and checks format-on-save proof & fallback', async () => {
  const blk = async (id: string, mutate: () => void, rt = 'rt-1', prep = () => seed()) => {
    let sent = (prep(), 0)
    const onSt = () => (mutate(), wake(rt), compat(rt))
    stub(onSt, () => (++sent, okW(rt)))
    expect((await expect(saveN(id)).rejects.toThrow(ownerMsg()), sent)).toBe(0)
  }
  const r2 = [{ id: ENV, createdAt: 2, pairingRevision: 2 }]
  await blk('f-rp', () => setRevs(r2, { retired: [ENV], sameHost: [] }))
  obs('editor_save_owner_changed')
  obs('editor_save_wake_ok', false)
  await blk('f-mv', () => setState({ worktreesByRepo: { r: [wt('/home/dev/moved')] } }))
  const sW2 = () => (seed('rt-0', { rev: 2 }), setWsl(2, 'ka', D1))
  const sW3 = () => (seed('rt-0', { rev: 3 }), setWsl(3, 'ko', D1), setWsl(4, 'ko', D1))
  await blk('f-guid', () => (setWsl(2, 'ka', null), setWsl(2, 'ka', D2)), 'rt-x', sW2)
  await blk('f-pend', () => (setWsl(5, U, D1), setWsl(4, U, D1)), 'rt-p', sW3)
  let [fl, seen]: [number, string[]] = [0, []]
  const stop = regFlush('ff', async () => (++fl === 2 && wake('rt-b'), true))
  const fmtW = (r: R) => (r.method === 'files.formatText' ? fmtOk('fmt-b') : okW())
  stub('rt-b', (r) => (seen.push(`${tag(r)}:${txt(r)}`), fmtW(r)), 'rt-0', fmtO)
  expect(await saveN('ff', 'raw').finally(stop)).toBe('written')
  expect(seen).toEqual(['files.formatText:rt-b:raw', 'files.writeIfUnchanged:rt-b:fmt-b'])
  let [ph, wr]: ['f' | 'w', string[]] = ['f', []]
  const swS = () => (wake(ph === 'f' ? 'rt-b' : 'rt-c'), compat(ph === 'f' ? 'rt-b' : 'rt-c'))
  const swF = () => ((ph = 'w'), cc.clearRuntimeCompatibilityCache(ENV), fmtOk('from-b'))
  stubF(swS, swF, (r) => (wr.push(r.method), okW('rt-c')), 'rt-0', fmtO)
  await expect(saveN('fs', 'raw')).rejects.toThrow()
  expect((obs('editor_save_owner_changed', false), wr)).toEqual([])
  let [fmtC, fb]: [number, string[]] = [0, []]
  const failF = () => (++fmtC, err('runtime_error'))
  stubF('rt-b', failF, (r) => (fb.push(txt(r)), okW()), 'rt-0', fmtO)
  expect([await saveN('ffb', 'raw'), fmtC, fb]).toEqual(['written', 1, ['raw']])
})
it('refreshes stale compat cache for Overwrite, scopes opt-in & pins', async () => {
  let [stC, writes]: [number, string[]] = [0, []]
  const onSt = () => (++stC === 2 && wake('rt-b'), compat('rt-b'))
  stub(onSt, (r) => (writes.push(`${tag(r)}:${txt(r)}`), okW('rt-b')), 'rt-a', w0)
  const so = await save(openFile('fo', 'old', 'over'), 'over', 'overwrite')
  expect([so, writes]).toEqual(['written', ['files.write:rt-b:over']])
  for (const m of [0, 1, 2]) {
    let [badSent, beforeSend] = [0, vi.fn()]
    stub('rt-b', () => (++badSent, okW('rt-b')), 'rt-a', { warm: m > 0 })
    const o = pinO(m < 2 ? 'rt-wrong' : 'rt-b', { beforeSend, ...(m < 2 ? rOpt : {}) })
    await expect(rpc(o)).rejects.toBeInstanceOf(ChangedErr)
    expect([badSent, beforeSend.mock.calls.length]).toEqual([0, 0])
  }
  const { promise: qWait, resolve: relQ } = Promise.withResolvers<unknown>()
  let held = false
  const qSt = () => (!held ? ((held = true), qWait) : compat('rt-b'))
  const pq = (stub(qSt, () => okW('rt-b'), 'rt-a'), ensureCompat(ENV, { directSendQueuedAt: 1 }))
  await expect(rpc(pinO('rt-wrong', rOpt))).rejects.toBeInstanceOf(ChangedErr)
  await (relQ(compat('rt-a')), pq)
  stub('rt-b', () => moved(), 'rt-a')
  cc.markRuntimeEnvironmentCompatible(RELAY, compat('rt-a').result)
  await expect(rpc(pinO('rt-b', rOpt), RELAY)).rejects.toThrow(ID_ERR)
  type P = (string | undefined)[]
  const [fmtPins, artPins, expPins, fWrites]: [P, P, P, string[]] = [[], [], [], []]
  const retryA = (pins: P, next: unknown) => (r: R) => (
    pins.push(pin(r)),
    pin(r) === 'rt-a' ? (wake('rt-b'), moved()) : next
  )
  const recInf = (r: R) => (fWrites.push(`${pin(r)}:${txt(r)}`), okW())
  stubF('rt-b', retryA(fmtPins, fmtOk('fmt-b')), recInf, 'rt-a', { ...fmtO, ...w0 })
  const sf = await saveN('f-inf', 'raw')
  await (stub('rt-b', retryA(artPins, okW()), 'rt-a', w0), artWrite())
  stub('rt-b', (r) => (expPins.push(pin(r)), moved()), 'rt-a', w0)
  await expect(artWrite('rt-a')).rejects.toThrow(ID_ERR)
  expect([sf, fmtPins, fWrites]).toEqual(['written', ['rt-a', 'rt-b'], ['rt-b:fmt-b']])
  expect([artPins, expPins]).toEqual([['rt-a', 'rt-b'], ['rt-a']])
})
it('saves folder child, queues/discards wake saves, handles fallbacks, and pins reads', async () => {
  const [fp, cp] = ['/home/dev/folder', '/home/dev/folder/sub']
  const fw = (folderPath = fp) => [makeFolderWorkspace({ id: 'fw', folderPath })]
  const repos = [repo('rs', `${fp}/ssh`, 'ssh:box'), repo('rc', cp)]
  const ex = { worktreeId: 'folder:fw', filePath: `${cp}/note.ts`, relativePath: 'sub/note.ts' }
  const setFw = () => setState({ folderWorkspaces: fw(), repos })
  const sFw = (fmt: boolean) => (seed('rt-1', { fmt }), setFw(), openFile('f-fw', 'old', 'new', ex))
  expect((stub('rt-1', () => okW('rt-1')), await save(sFw(false), 'new'))).toBe('written')
  let mvW = 0
  const mvF = () => (setState({ folderWorkspaces: fw('/home/dev/m') }), fmtOk('fmt', 'rt-1'))
  stubF('rt-1', mvF, () => (++mvW, okW('rt-1')))
  expect((await expect(save(sFw(true), 'new')).rejects.toThrow(ownerMsg()), mvW)).toBe(0)
  const runQ = async (id: string, discard: boolean) => {
    const { promise: g, resolve: rel } = Promise.withResolvers<void>()
    let [p, out]: [number, string[]] = [0, []]
    const qS = async () => (++p === 1 ? (await g, wake('rt-1'), compat('rt-1')) : compat('rt-1'))
    stub(qS, (r) => (out.push(txt(r)), okW('rt-1')), 'rt-0')
    const a = save(openFile(id, 'init', 'A'), 'A')
    await vi.waitFor(() => expect(p).toBe(1))
    const upd = (s = getState()) => (s.setEditorDraft(id, 'B'), s.markFileDirty(id, true), of0()!)
    const b = save(upd(), 'B')
    const [d, r] = [discard && discardGen(bufId(getState(), id), [id]), rel()]
    return (expect([d, r, await Promise.all([a, b])][2]).toEqual(['written', 'written']), out)
  }
  expect([await runQ('fq', false), await runQ('fqd', true)]).toEqual([['A', 'B'], []])
  const src = (seed(), openFile('v-0', U, U, { filePath: `${WT}/v-0.ts` }))
  const oth = openFile('v-1', U, U, { filePath: `${WT}/v-1.ts` })
  const pick = (id: string, ids: string[]) => liveEditorSaveWriter(getState(), id, ids, 'user', src)
  const tw = { ...src, id: 'v-tw' }
  const dup = { ...src, id: 'v-dup' }
  const r01 = [pick('v-0', ['v-0']), (setState({ openFiles: [tw] }), pick('v-0', ['v-tw']))]
  const r2 = (setState({ openFiles: [{ ...oth, id: 'v-dup' }, dup] }), pick('v-dup', ['v-dup']))
  expect([...r01, r2]).toEqual([src, tw, dup])
  const csv = openFile('fc', 'a', 'b', { csvPreviewOnly: true })
  await expect(save(csv, 'b')).rejects.toThrow('Large CSV previews are read-only.')
  expect(track).not.toHaveBeenCalled()
  const r0a = { target: tgt(), worktreeId: 'wt', ...pinO('rt-a') }
  const wp = { worktree: 'wt', relativePath: 'note.ts', content: 'x' }
  const wpL = { ...wp, expectedExecutionHostId: 'local' as const }
  const pre = { expectedSignature: sigOf('x') }
  const runP = () => writeUnchanged({ ...r0a, worktreePath: WT }, f0.filePath, 'x', wpL, pre)
  const seen: string[] = []
  const cap = (rt: string) => ok({ ...compat(rt).result, capabilities: [OWN_CAP] }, rt)
  const onR = (rt: string) => (r: R) => (seen.push(tag(r)), ok({ content: 'x' }, rt))
  const runC = (rt: string) => (stub(() => cap(rt), onR(rt), rt), runP())
  expect((await expect(runC('rt-b')).rejects.toBeInstanceOf(ConnErr), seen)).toEqual([])
  expect([await runC('rt-a'), seen]).toEqual([{ ok: true, unchanged: true }, ['files.read:rt-a']])
  const fbSeen: string[] = []
  const [gp, rf] = [vi.fn(async () => null), vi.fn(async () => ({}))]
  const fbR = (r: R) =>
    r.method === 'files.read' ? err('e', 'binary_file') : ok({ content: 'b' }, 'rt-b')
  const fs = { grantRuntimeFilePreview: gp, readFile: rf }
  stub('rt-a', (r) => (fbSeen.push(tag(r)), fbR(r)), 'rt-a', { fs })
  const { readRuntimeFileContent: rF, readWorktreeFileContent: rW } = rc
  const png = { ...r0a, filePath: `${WT}/p.png`, relativePath: 'p.png', pageOversizedBinary: true }
  await expect(rF({ ...r0a, filePath: '/a', terminalArtifactGrantId: 'g1' })).rejects.toThrow()
  await expect(rW({ ...r0a, worktreeId: null, worktreePath: null }, '/a')).rejects.toThrow()
  expect(await rF(png)).toMatchObject({ content: '', isBinary: true })
  expect([gp.mock.calls.length, rf.mock.calls.length, fbSeen]).toEqual([0, 0, ['files.read:rt-a']])
})
