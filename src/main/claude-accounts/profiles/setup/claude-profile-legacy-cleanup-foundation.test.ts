import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lock } from '../../../../shared/filesystem/file-lock'
import type { ExclusiveMoveResult as MvRes } from '../../../filesystem/exclusive-move-helper'
import * as glock from '../../../claude/configuration/claude-global-config-lock'
import * as paths from '../claude-profile-paths'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'
const roots: string[] = []
const makeRoot = (p: string) =>
  ((d) => (roots.push(d), d))(fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), p))))
const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true })
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
afterEach(() => void roots.splice(0).toReversed().forEach(rm))
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const snap = (id: string, sz = 10, c = 'a') => `${id}:${sz}:${c.repeat(64)}`
const [rd, wr, ex] = [(p: string) => fs.readFileSync(p, 'utf8'), fs.writeFileSync, fs.existsSync]
const [ren, rdJ] = [fs.renameSync, (p: string) => JSON.parse(rd(p))]
const wrJ = (p: string, v: unknown) => wr(p, `${JSON.stringify(v)}\n`)
const rej = (p: Promise<unknown>, m: string) => expect(p).rejects.toThrow(m)
const rejC = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code })
const idOf = (p: string) => ((s) => `${s.dev}:${s.ino}`)(fs.lstatSync(p, { bigint: true }))
type Hook = (a: string, b: string) => MvRes | void
const once =
  (hit: (a: string, b: string) => boolean, fn: () => void, d = false): Hook =>
  (a, b) =>
    void (!d && hit(a, b) && ((d = true), fn()))
type EK = 'other' | 'occupied' | 'unsupported'
const errM = (kind: EK, code: string) => ({ ok: false as const, kind, code })
const doMv = (a: string, b: string): MvRes =>
  !ex(a) ? errM('other', 'ENOENT') : ex(b) ? errM('occupied', 'EEXIST') : (ren(a, b), { ok: true })
const mkMv = (retireDir: string, hook?: Hook) => ({
  retireDir,
  retireDirId: idOf(retireDir),
  session: { held: () => true, move: async (a: string, b: string) => hook?.(a, b) ?? doMv(a, b) }
})
const buf = (v: unknown) =>
  v === undefined ? undefined : Buffer.from(typeof v === 'string' ? v : JSON.stringify(v))
const parse = (s: string | Buffer) =>
  flt.parseStrictProfileJson(Buffer.isBuffer(s) ? s : Buffer.from(s))
const plan = (s: flt.LegacySurface, c?: unknown, p?: unknown, y?: unknown, d = false) =>
  flt.planLegacySettingsMigration(s, buf(c), buf(p), buf(y), d)
const parseTx = (r: unknown, h = '10:20') => io.parseTxRecord(r, h)
const [vSnap, vStage] = [snap('1:2'), snap('1:3', 12, 'b')]
const mkBase = (t1: string, t2 = 'absent') => ({
  'settings.json': { target: t1, sync: 'absent' },
  'settings.local.json': { target: t2, sync: 'absent' }
})
const dSurf = { 'settings.json': 'pending', 'settings.local.json': 'done' } as const
const dRec = { version: 1 as const, homeIdentity: '10:20', status: 'active' as const, op: null }
const baseRec = (ov?: Partial<io.TxRecord>): io.TxRecord =>
  Object.assign({ ...dRec, txId: io.createTxId(), baseline: mkBase(vSnap), surfaces: dSurf }, ov)
describe('strict JSON, sync ledger & legacy settings filter', () => {
  it('rejects duplicate keys, lossy numbers in O(N), invalid UTF-8/BOM, and bad ledgers', () => {
    const d1 = ['{"a":1,"apiKeyHelper":"c","apiKeyHelper":"p"}', '{"a":0,"n":{"k":1,"k":2}}']
    const d2 = ['{"x":null,"arr":[{"a":1,"\\u0061":2}]}', '{"__proto__":1,"__proto__":2}']
    ;[...d1, ...d2].forEach((b) => expect(() => parse(b)).toThrow('Duplicate key'))
    const n1 = '1e-999 -1e-400 1e999 9007199254740993 9007199254740992.0 9007199254740992e0 -0'
    const chkL = (n: string) => expect(() => parse(`{"x":null,"n":${n}}`)).toThrow('Lossy')
    ;[...n1.split(' '), '1.0000000000000001'].forEach(chkL)
    const t0 = performance.now()
    expect(() => parse(`{"n":1.${'0'.repeat(20_000)}1}`)).toThrow('Lossy number')
    expect(performance.now() - t0).toBeLessThan(50)
    const bR = [Buffer.from([0xff, 0xfe]), '\uFEFF\uFEFF{"a":1}']
    bR.forEach((b) => expect(() => parse(b)).toThrow('Invalid JSON'))
    expect(() => parse('[1,2]')).toThrow('Expected object')
    const ok = '\uFEFF{"t":true,"f":false,"n":null,"i":9007199254740991,"d":0.1,"arr":["x","x"]}'
    eq(parse(ok), JSON.parse(ok.slice(1)))
    const [dig, sl] = [sha('dark'), (v: unknown) => ({ statusLine: v })]
    const gs = [{}, { theme: dig, ...sl({ copied: dig, pending: true }) }, sl({}), sl(dig)]
    gs.forEach((g) => eq(flt.isValidSyncLedger(g), true))
    const b1 = [{ theme: 'no-sha' }, { theme: { a: 1 } }, { theme: 42 }]
    const b2 = [sl({ copied: 'bad' }), sl({ pending: false }), sl({ copied: dig, extra: 1 })]
    for (const bad of [...b1, ...b2]) {
      expect(() => flt.validateSyncLedger(bad)).toThrow('Invalid sync ledger')
      expect(() => plan('settings.json', { theme: 'd' }, { theme: 'l' }, bad)).toThrow('ledger')
    }
  })
  it('handles missing personal settings.local.json, secret stripping, MCP divergence, and __proto__', () => {
    const [managed, prior] = [{ model: 'mine', theme: 'light' }, { theme: sha('light') }]
    eq(plan('settings.local.json', managed, undefined, prior), { kind: 'skip', outcome: 'absent' })
    const rem = plan('settings.local.json', managed, {}, prior)
    const remOut = rem.kind === 'replace' && [JSON.parse(rem.nextText!), rem.nextRecord]
    eq(remOut, [{ model: 'mine' }, {}])
    const priv = { env: { ANTHROPIC_API_KEY: 'sk-personal' } }
    const del = { kind: 'delete', nextRecord: {}, outcome: 'synced' }
    eq(plan('settings.local.json', priv, priv), del)
    const base = { command: 'npx', args: ['a'] }
    const edited = { command: 'npx', args: ['custom'] }
    const copied = { ...base, headers: { Authorization: 'Bearer p' } }
    const env = { ANTHROPIC_API_KEY: 'sk-p', SHARED: 'v1' }
    const mcp = { copied, editedArgs: { command: 'npx', args: ['orig'] } }
    const personal = { theme: 'dark', apiKeyHelper: '/bin/personal', env, mcpServers: mcp }
    const aEnv = { ...env, ANTHROPIC_AUTH_TOKEN: 'acct-own' }
    const aMcp = { copied, editedArgs: edited }
    const eMcp = { copied: base, editedArgs: edited }
    const acct = { ...personal, APIKEYHELPER: '/bin/personal', env: aEnv, mcpServers: aMcp }
    const res = plan('settings.json', acct, personal, { theme: sha('dark') })
    const eEnv = { ANTHROPIC_AUTH_TOKEN: 'acct-own', SHARED: 'v1' }
    const exp = { theme: 'dark', APIKEYHELPER: '/bin/personal', env: eEnv, mcpServers: eMcp }
    eq(res.kind === 'replace' && JSON.parse(res.nextText!), exp)
    const pr = '{"__proto__":{"test":true},"model":"a"}'
    const p1 = plan('settings.json', '{}', pr, '{}')
    const t1 = p1.kind === 'replace' ? p1.nextText! : ''
    eq([t1.includes('"__proto__"'), t1.includes('"model": "a"')], [true, true])
    eq(p1.kind === 'replace' && plan('settings.json', t1, pr, p1.nextRecord).kind, 'noop')
  })
})
describe('identity-bound cleanup IO, retirement & strict TxRecord schema', () => {
  it('requires atomic mover, refuses swaps/non-canonical paths, and restores replaced tx', async () => {
    const root = makeRoot('orca-cleanup-io-')
    const [parentDir, foreign, parked] = ['acct', 'foreign', 'parked'].map((n) => join(root, n))
    const [txDir, rDir] = [join(parentDir, '.cleanup-tx'), join(parentDir, '.cleanup-retire')]
    ;[txDir, rDir, foreign].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const [parentId, dirId] = await Promise.all([parentDir, txDir].map(io.assertRealDir))
    const baseCtx: io.OwnedTxIdentity = { parentDir, parentId, dir: txDir, dirId }
    const mvCtx: io.OwnedTxIdentity = { ...baseCtx, ...mkMv(rDir) }
    const symP = join(root, 'sym-acct')
    fs.symlinkSync(parentDir, symP, 'junction')
    const dotC = { ...baseCtx, parentDir: `${parentDir}/.`, dir: `${parentDir}/./.cleanup-tx` }
    const symC = { ...baseCtx, parentDir: symP, dir: join(symP, '.cleanup-tx') }
    eq([await io.verifyOwnedTxPaths(dotC), await io.verifyOwnedTxPaths(symC)], [false, false])
    const [txPath, lockPath] = [join(txDir, 'tx.json'), join(txDir, 'tx.lock')]
    const [fTx, fLock] = [join(foreign, 'tx.json'), join(foreign, 'tx.lock')]
    void (wr(lockPath, ''), wr(fTx, 'sentinel-tx'), wr(fLock, 'sentinel-lock'))
    const ret = (f: string, c = mvCtx) => io.retireCompletedCleanupTx({ ...c, txPath, txFileId: f })
    const swap = () => (ren(txDir, parked), fs.symlinkSync(foreign, txDir, 'junction'))
    const restore = () => (rm(txDir), ren(parked, txDir))
    const sents = () => [rd(fTx), rd(fLock)]
    const txId = await io.writePrivateJsonAtomic(mvCtx, txPath, baseRec())
    eq(await io.unlinkVerifiedOwnedFile(mvCtx, lockPath, idOf(lockPath)), 'mismatch')
    eq([await ret(txId, baseCtx), ex(txPath)], ['refused', true])
    const lost = await ret(txId, { ...mvCtx, session: { held: () => false } })
    void (eq([lost, ex(txPath)], ['refused', true]), swap())
    eq([await ret(txId), sents()], ['refused', ['sentinel-tx', 'sentinel-lock']])
    void (rm(txDir), fs.mkdirSync(txDir), wr(txPath, 'new-tx'), wr(lockPath, 'new-lk'))
    eq([await ret(txId), rd(txPath), rd(lockPath)], ['refused', 'new-tx', 'new-lk'])
    void (restore(), eq([await ret(txId), ex(txPath), ex(lockPath)], ['retired', false, true]))
    const holdPath = join(txDir, 's0-hold')
    const { snap: hSnap } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'), mvCtx)
    eq(await io.retireHold(mvCtx, holdPath, hSnap), 'retired')
    const { snap: hSnap2 } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'), mvCtx)
    void (wr(holdPath, '{"lateWrite":true}\n'), eq(rd(holdPath), '{"lateWrite":true}\n'))
    eq(await io.retireHold(mvCtx, holdPath, hSnap2), 'conflict')
    const txId2 = await io.writePrivateJsonAtomic(mvCtx, txPath, baseRec())
    const [onTx, repl] = [(a: string) => a === txPath, join(root, 'foreign-tx.json')]
    const hTx = (wr(repl, 'replacement-tx'), once(onTx, () => ren(repl, txPath)))
    const r2 = await ret(txId2, { ...baseCtx, ...mkMv(rDir, hTx) })
    eq([r2, rd(txPath)], ['refused', 'replacement-tx'])
    const txId3 = await io.writePrivateJsonAtomic(mvCtx, txPath, baseRec())
    const qItem = (wr(join(rDir, 'item'), 'occ'), join(rDir, 'item'))
    void (eq([await ret(txId3), rd(qItem), ex(txPath)], ['refused', 'occ', true]), rm(qItem))
    const realUnl = fsp.unlink
    using _u = vi.spyOn(fsp, 'unlink').mockImplementationOnce(async (t) => (swap(), realUnl(t)))
    eq([await ret(txId3), sents()], ['retired', ['sentinel-tx', 'sentinel-lock']])
  })
  it('enforces safe async lock, atomic move races, nlink=2 recovery, O(1) stage & 4 MiB cap', async () => {
    const root = makeRoot('orca-cleanup-verify-')
    const [dataRoot, userHome, txD, tRet] = ['data', 'user', 'tx', '.r'].map((n) => join(root, n))
    const host = { runtime: 'host', executionHostId: 'local' } as const
    const profile = paths.describeClaudeProfile(dataRoot, 'acct1', host)
    const rDir = join(dirname(profile.home), '.ret')
    ;[profile.home, rDir, txD, tRet].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const homeId = await io.assertRealDir(profile.home)
    const [reg, sym, hard, big] = ['reg', 'sym', 'hard', 'big'].map((n) => join(root, `${n}.json`))
    void (wr(reg, '{}'), fs.symlinkSync(reg, sym), fs.linkSync(reg, hard))
    await Promise.all([sym, hard].map((p) => rej(io.readVerifiedFile(p), 'Unsafe')))
    const bigBuf = Buffer.alloc(io.CLEANUP_MAX_BYTES + 1, 0x20)
    await (wr(big, bigBuf), rej(io.readVerifiedFile(big), 'File too large'))
    const bigH = createHash('sha256').update(bigBuf).digest('hex')
    eq(await io.verifySlot(big, `${idOf(big)}:${bigBuf.length}:${bigH}`), 'mismatch')
    const [tmpF, tmpS, rId, dId] = [join(txD, 'sf'), join(txD, 'st'), idOf(root), idOf(txD)]
    const tCtx = { parentDir: root, parentId: rId, dir: txD, dirId: dId, ...mkMv(tRet) }
    const realOpen = fsp.open
    const spyO = (fn: typeof fsp.open) => vi.spyOn(fsp, 'open').mockImplementation(fn)
    const spyOpen = (p: (fh: fsp.FileHandle, f: unknown, t: unknown) => unknown) =>
      spyO((...a) => realOpen(...a).then((f) => (p(f, a[1], a[0]), f)))
    using o1 = spyOpen((fh) => vi.spyOn(fh, 'sync').mockRejectedValueOnce(new Error('disk')))
    await rej(io.writeExclusiveFile(tmpF, Buffer.from('x'), tCtx), 'disk')
    void (eq(ex(tmpF), false), o1.mockRestore())
    const failS = () => (ren(tmpS, `${tmpS}p`), wr(tmpS, 'foreign'), Promise.reject(new Error('s')))
    using o2 = spyOpen((fh) => vi.spyOn(fh, 'stat').mockImplementationOnce(failS))
    await rej(io.writeExclusiveFile(tmpS, Buffer.from('x'), tCtx), 's')
    void (eq(rd(tmpS), 'foreign'), o2.mockRestore())
    const mp = paths.claudeProfileMarkerPath(profile)
    const [hp, sp, lp] = [`${mp}.held`, `${mp}.stage`, `${mp}.lock`]
    const unv = { version: 1, accountId: 'acct1', runtime: 'host' }
    const [v1, v2, v3, v4, v6, v7] = [1, 2, 3, 4, 6, 7].map((n) => ({ ...unv, cleanupVersion: n }))
    const pubM = io.publishClaudeProfileMarker
    const pub = (cv: number, hook?: Hook, id = homeId) =>
      pubM({ profile, cleanupVersion: cv, expectedHomeIdentity: id, ...mkMv(rDir, hook) })
    const onStg = (a: string, b: string) => a === sp && b === mp
    const onRb = (a: string, b: string) => a === mp && b === sp
    const eio = () => Promise.reject(Object.assign(new Error('eio'), { code: 'EIO' }))
    const ms = ['', 'eio', 'lnk'] as const
    const pairs = [v4, null].flatMap((i) => ms.map((m) => [i, i ? 5 : 2, m] as const))
    {
      let onOpen: (() => void) | null = null
      const [noop, hitO] = [() => {}, (fn: () => void) => ((onOpen = null), fn(), eio())]
      const go = async (c: number, h?: Hook) => [await pub(c, h), rdJ(mp), idOf(mp), ex(hp), ex(sp)]
      const hiE = (id: string) => ['preserved-higher', v6, id, false, false]
      const hi2 = (id: string, ...t: unknown[]) => [hiE(id), hiE(id), ...t]
      using _e = spyO((...a) => (onOpen && a[0] === mp ? hitO(onOpen) : realOpen(...a)))
      for (const [init, cv, m] of [[v2, 3, ''] as const, ...pairs]) {
        void (init ? wrJ(mp, init) : rm(mp))
        const [oId, sub, sib] = [init ? idOf(mp) : null, join(root, `s${cv}`), join(root, 'k')]
        const subId = (wrJ(sub, v1), m === 'lnk' && fs.linkSync(sub, sib), idOf(sub))
        const h = once(onStg, () => (ren(sub, sp), (onOpen = m === 'eio' ? noop : null)))
        await rejC(pub(cv, h), 'retained-conflict')
        eq(init ? [rdJ(mp), idOf(mp)] : [ex(mp)], init ? [init, oId] : [false])
        const got = [ex(hp), rdJ(sp), idOf(sp), fs.lstatSync(sp).nlink, onOpen]
        void (eq(got, [false, v1, subId, m === 'lnk' ? 2 : 1, null]), rm(sp), rm(sib))
      }
      for (const [init, cv, m] of pairs) {
        void (init ? wrJ(mp, init) : rm(mp))
        const [sub, hi, sib] = ['s', '6', 'k'].map((k) => join(root, `r${k}${cv}${m}`))
        void (wrJ(sub, v1), m === 'lnk' && fs.linkSync(sub, sib), wrJ(hi, v6))
        const h1 = once(onStg, () => (ren(sub, sp), (onOpen = m === 'eio' ? noop : null)))
        const [hiId, h2] = [idOf(hi), once(onRb, () => ren(hi, mp))]
        eq([await go(cv, (a, b) => (h1(a, b), h2(a, b))), await go(cv), onOpen], hi2(hiId, null))
        rm(sib)
      }
      const wr6 = () => wrJ(mp, v6)
      for (const [init, cv] of [v4, null].map((i) => [i, i ? 5 : 2] as const)) {
        for (const mode of ['A', 'B1', 'B2', 'B7', 'S2'] as const) {
          const oId = (init ? wrJ(mp, init) : rm(mp), init ? idOf(mp) : null)
          const [hi, occ, sub] = ['6', '7', '1'].map((k) => join(root, `a${k}${cv}${mode}`))
          let [expId, n] = ['', 0]
          const hk: Hook = (a, b) => {
            if (onStg(a, b) && ++n === 1) {
              const r = doMv(a, b)
              const sA = () => (wrJ(hi, v6), (expId = idOf(hi)), ren(hi, mp), (onOpen = noop))
              const sB = () => ((expId = idOf(mp)), (onOpen = /B[17]/.test(mode) ? wr6 : noop))
              return (mode === 'A' ? sA() : sB(), r)
            }
            const s2 = mode === 'S2' && onStg(a, b) && n === 2
            void (mode === 'B2' && onRb(a, b) && wr6())
            void (mode === 'B7' && onStg(a, b) && n === 2 && (wrJ(occ, v7), ren(occ, mp)))
            return void (s2 && (wrJ(sub, v1), (expId = idOf(sub)), ren(sub, sp)))
          }
          if (mode === 'B7') {
            await rejC(pub(cv, hk), 'retained-conflict')
            const [v7Id, st] = [idOf(mp), [rdJ(mp), ex(hp), rdJ(sp), idOf(sp), onOpen]]
            const r2 = (eq(st, [v7, false, v6, expId, null]), await pub(cv))
            const g2 = [r2, rdJ(mp), idOf(mp), rdJ(sp), idOf(sp)]
            void (eq(g2, ['preserved-higher', v7, v7Id, v6, expId]), rm(sp))
          } else if (mode === 'S2') {
            await rejC(pub(cv, hk), 'retained-conflict')
            const lv = () => (init ? [rdJ(mp), idOf(mp)] : [ex(mp)])
            const [lvE, nlk] = [init ? [init, oId] : [false], fs.lstatSync(sp).nlink]
            eq([lv(), ex(hp), rdJ(sp), idOf(sp), nlk, onOpen], [lvE, false, v1, expId, 1, null])
            await rejC(pub(cv), 'EEXIST')
            void (eq([lv(), rdJ(sp), idOf(sp), ex(hp)], [lvE, v1, expId, false]), rm(sp))
          } else {
            eq([await go(cv, hk), await go(cv), onOpen], hi2(expId, null))
          }
        }
      }
      for (const eio2 of [false, true]) {
        let [n, fd, v4Id] = [0, (wrJ(mp, v4), fs.openSync(mp, 'r+')), idOf(mp)]
        const wrFd = () => (fs.writeSync(fd, `${JSON.stringify(v6)}\n`, 0), fs.fsyncSync(fd))
        const hk: Hook = (a, b) =>
          void (onStg(a, b) && (++n === 1 ? (eio2 ? (onOpen = noop) : wrFd()) : n === 2 && wrFd()))
        const f = async () => [await go(5, hk), await go(5), fs.fstatSync(fd).nlink, onOpen]
        eq(await f().finally(() => fs.closeSync(fd)), hi2(v4Id, 1, null))
      }
    }
    {
      let [arm, stId, v4Id] = [false, '', (wrJ(mp, v4), idOf(mp))]
      const onC = (f: fsp.FileHandle, c = f.close.bind(f)) => (f.close = () => c().then(wr1))
      const [wr1, hk] = [() => wrJ(mp, v1), once(onStg, () => (arm = true))]
      using _c = spyOpen((f, _, p) => arm && p === mp && ((arm = false), (stId = idOf(mp)), onC(f)))
      const st = () => [rdJ(mp), idOf(mp), rdJ(sp), idOf(sp), fs.lstatSync(sp).nlink, ex(hp), arm]
      await rejC(pub(5, hk), 'retained-conflict')
      const exp = [v4, v4Id, v1, stId, 1, false, false]
      void (eq(st(), exp), await rejC(pub(5), 'EEXIST'), eq(st(), exp), rm(sp))
    }
    const [lId, hId] = (wrJ(mp, v1), wrJ(hp, v4), [idOf(mp), idOf(hp)])
    const recG = [await pub(1), rdJ(mp), idOf(mp), rdJ(sp), idOf(sp), ex(hp)]
    void (eq(recG, ['preserved-higher', v4, hId, v1, lId, false]), rm(sp))
    void (wrJ(mp, v1), wrJ(hp, v4), wr(sp, 'OCC'), await rejC(pub(1), 'retained-conflict'))
    void (eq([rdJ(mp), rdJ(hp), rd(sp)], [v1, v4, 'OCC']), rm(sp), rm(hp))
    const repN = async (n: number, fn: () => Promise<unknown>): Promise<void> =>
      n > 0 ? (await fn(), repN(n - 1, fn)) : undefined
    for (const liveRec of [unv, v1]) {
      const fId = (wrJ(mp, liveRec), wr(lp, 'FOREIGN'), fs.utimesSync(lp, 0, 0), idOf(lp))
      await rej(pub(1), 'locked')
      void (eq([rd(lp), idOf(lp), rdJ(mp)], ['FOREIGN', fId, liveRec]), rm(lp))
      for (const n of [10, 100]) {
        const mk = () => Array.from({ length: n }, (_, i) => wr(join(lp, `c-${i}`), `c${i}`))
        void (fs.mkdirSync(lp), mk(), fs.utimesSync(lp, 0, 0), await rej(pub(1), 'locked'))
        void (eq(fs.readdirSync(lp).length, n), rm(lp))
      }
    }
    const [lpPark, onPark] = [`${lp}.park`, (a: string, b: string) => a === mp && b === hp]
    const addSent = (wrJ(mp, v1), once(onPark, () => wr(join(lp, 'sentinel'), 'KEEP')))
    eq([await pub(2, addSent), rd(join(lp, 'sentinel'))], ['written', 'KEEP'])
    const repLk = (rm(lp), wrJ(mp, v1), once(onPark, () => (ren(lp, lpPark), fs.mkdirSync(lp))))
    eq([await pub(2, repLk), ex(lp), ex(lpPark)], ['written', true, true])
    void (rm(lp), rm(lpPark))
    const noBin = { profile, expectedHomeIdentity: homeId, openMove: { program: join(root, 'no') } }
    const pubN = (c: number, o = noBin) => pubM({ ...o, cleanupVersion: c })
    await rejC(pubN(3), 'cross-filesystem')
    eq([rdJ(mp), await pubN(2)], [v2, 'unchanged'])
    const [spSib, spn] = [join(dirname(mp), 'foreign-stage.link'), vi.fn()]
    const spId = (wrJ(mp, v2), wr(sp, 'FOREIGN'), fs.linkSync(sp, spSib), idOf(sp))
    const noSpn = { ...noBin, openMove: { ...noBin.openMove, spawn: spn } }
    {
      using rs = vi.spyOn(fsp, 'readdir')
      await repN(110, async () => eq(await pubN(2, noSpn), 'unchanged'))
      await repN(110, async () => eq(await pubN(1, noSpn), 'preserved-higher'))
      const g = [spn.mock.calls.length, rs.mock.calls.length, rd(sp), idOf(sp), rdJ(mp)]
      eq(g, [0, 0, 'FOREIGN', spId, v2])
    }
    void (rm(sp), rm(spSib))
    for (const before of [true, false]) {
      const r4 = (wrJ(mp, v1), join(root, `v4-${String(before)}.json`))
      const h = once(before ? onPark : onStg, () => (wrJ(r4, v4), ren(r4, mp)))
      eq([await pub(2, h), rdJ(mp), ex(hp), ex(sp)], ['preserved-higher', v4, false, false])
    }
    const nsup: Hook = (_, b) => (b === mp ? errM('unsupported', 'ENOTSUP') : undefined)
    await (wrJ(mp, v2), rejC(pub(3, nsup), 'cross-filesystem'))
    eq([ex(mp), rdJ(hp), ex(sp)], [false, v2, false])
    eq([await pub(1), rdJ(mp), ex(hp)], ['preserved-higher', v2, false])
    const syncW = (wrJ(mp, unv), paths.prepareClaudeProfileDirectory(dataRoot, profile, userHome))
    const chkLk = once(onPark, () => expect(() => syncW.markSetUp(2)).toThrow('locked'))
    eq(await pub(1, chkLk), 'written')
    for (const cv of [2, 3]) {
      const [res, obj] = cv === 2 ? ['unchanged', v2] : ['written', v3]
      void (wrJ(mp, v2), wrJ(hp, v1), fs.linkSync(mp, sp))
      const g = [await pub(cv), rdJ(mp), fs.lstatSync(mp).nlink, ex(sp), ex(hp)]
      eq(g, [res, obj, 1, false, false])
    }
    await (wrJ(mp, v2), wr(sp, 'foreign-stage'), expect(pub(3)).rejects.toThrow())
    void (eq([rd(sp), rdJ(mp)], ['foreign-stage', v2]), rm(sp), wrJ(mp, v1))
    const listExt = (re: RegExp) => fs.readdirSync(dirname(mp)).filter((n) => re.test(n))
    {
      const fl = (h: fsp.FileHandle) => vi.spyOn(h, 'stat').mockRejectedValueOnce(new Error('st'))
      using _sf = spyOpen((fh, f) => void ((Number(f) & fs.constants.O_EXCL) !== 0 && fl(fh)))
      for (const n of [10, 90]) {
        await repN(n, () => rej(pub(2), 'st'))
        expect(listExt(/\.(stage|tmp)$/).length).toBeLessThanOrEqual(1)
      }
    }
    void (eq([await pub(2), rdJ(mp), listExt(/\.(stage|tmp)$/)], ['written', v2, []]), rm(mp))
    expect(await Promise.all([pub(1), pub(2)])).toContain('written')
    Array.from({ length: 20 }, (_, i) => wr(join(dirname(mp), `sib-${i}.txt`), 'x'))
    using rSpy = vi.spyOn(fsp, 'readdir')
    await repN(10, async () => eq(await pub(2), 'unchanged'))
    eq([rdJ(mp), rSpy.mock.calls.length, listExt(/\.(stage|tmp)$/)], [v2, 0, []])
    await rej(pub(3, undefined, '999:999'), 'Home changed')
  })
  it('strictly validates TxRecord schema, canonical dev:ino, and 4 MiB caps', () => {
    const [ns, sf, kind] = [{ theme: sha('dark') }, 'settings.json' as const, 'replace' as const]
    const o1 = { surface: sf, kind, step: 'target' as const, stage: 'armed' as const }
    const o2 = { expectedTarget: vSnap, expectedSync: 'absent', stageSnap: vStage, nextSync: ns }
    const mkOp = (p: Partial<io.ActiveOp> = {}): io.ActiveOp => ({ ...o1, ...o2, ...p })
    const d0 = { kind: 'delete', stageSnap: undefined, nextSync: {} } as const
    const [rep, del] = [mkOp(), mkOp({ ...d0, validationDecision: 'pending' })]
    const both = { 'settings.json': 'pending', 'settings.local.json': 'pending' } as const
    const done = { 'settings.json': 'done', 'settings.local.json': 'done' } as const
    const [s1, s2] = [snap('1:1'), snap('1:2', 10, 'c')]
    const [s9, s10] = [snap('1:9', 10, 'd'), snap('1:10', 12, 'e')]
    const two = (op: io.ActiveOp) => baseRec({ baseline: mkBase(s1, s2), surfaces: both, op })
    const bad = (b: unknown) => eq(parseTx(b), null)
    const gd = baseRec({ status: 'done', surfaces: done })
    const gSync = two(mkOp({ step: 'sync', expectedTarget: s9, stageSnap: s10 }))
    const gds = [baseRec({ op: rep }), baseRec({ op: del }), gd, gSync]
    gds.forEach((g) => expect(parseTx(g)).not.toBeNull())
    ;['10:020', '010:20'].forEach((id) => eq(parseTx(baseRec({ homeIdentity: id }), id), null))
    const bOp = (op: io.ActiveOp, p: object) => bad({ ...baseRec(), op: { ...op, ...p } })
    ;[{ kind: 'bogus' }, { stage: 'weird' }, { stageSnap: undefined }].forEach((p) => bOp(rep, p))
    ;[{ stageSnap: snap('1:02') }, { nextSync: { bad: { nested: 1 } } }].forEach((p) => bOp(rep, p))
    bOp(rep, { expectedTarget: 'absent', expectedSync: vSnap, stageSnap: vSnap })
    const d1 = [{ validationDecision: undefined }, { expectedTarget: 'absent' }]
    const d2 = [{ stage: 'committed', validationDecision: 'pending' }, { stageSnap: vStage }]
    ;[...d1, ...d2].forEach((p) => bOp(del, p))
    bad(baseRec({ status: 'done', surfaces: done, op: rep }))
    void (bad(baseRec({ status: 'done', op: null })), bad({ ...baseRec(), txId: '' }))
    void (bad(baseRec({ homeIdentity: '99:99' })), bad(baseRec({ surfaces: done, op: rep })))
    void (bad({ ...baseRec(), extra: true }), bad(two(mkOp({ expectedTarget: s1, stageSnap: s2 }))))
    bad(two(mkOp({ step: 'sync', expectedTarget: s1, stageSnap: s9 })))
    bad(baseRec({ baseline: mkBase(snap('1:2', io.CLEANUP_MAX_BYTES + 1)) }))
  })
})
describe('Claude global config lock ordering and non-reentrancy', () => {
  it('rejects re-entrant calls (including aliases) and orders primary before legacy', async () => {
    const root = makeRoot('orca-lock-order-')
    const [p, l] = [join(root, '.claude.json'), join(root, '.config.json')]
    const [both, ser] = [glock.withClaudeGlobalConfigLocks, glock.runSerializedForClaudeConfig]
    const reS = (f: string, g: () => Promise<unknown> = async () => 1) => rej(ser(f, g), 'deadlock')
    const glk = (wr(p, '{}'), wr(l, '{}'), glock.withClaudeGlobalConfigLock)
    await reS(p, () => glk(join(root, '.', '.claude.json'), async () => 1))
    for (const [held, other] of [p, l].map((a, i) => [a, i ? p : l])) {
      const rel = await lock(held, { lockfilePath: `${held}.lock`, realpath: false })
      eq([await both(p, l, async () => 'ran').finally(rel), ex(`${other}.lock`)], ['locked', false])
    }
    const ran = await both(p, l, async () => (await reS(p), await reS(l), 'ok'))
    eq([ran, await both(p, p, async () => 'same')], ['ok', 'same'])
  })
})
