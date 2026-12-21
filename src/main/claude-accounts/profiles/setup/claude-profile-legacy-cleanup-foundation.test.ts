import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lock } from '../../../../shared/filesystem/file-lock'
import * as glock from '../../../claude/configuration/claude-global-config-lock'
import * as paths from '../claude-profile-paths'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'

const roots: string[] = []
const makeRoot = (p: string) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), p)))
  return (roots.push(dir), dir)
}
const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true })
afterEach(() => void roots.splice(0).toReversed().forEach(rm))
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const snap = (id: string, sz = 10, c = 'a') => `${id}:${sz}:${c.repeat(64)}`
const [rd, wr, ex] = [(p: string) => fs.readFileSync(p, 'utf8'), fs.writeFileSync, fs.existsSync]
const [rdJ, eq] = [
  (p: string) => JSON.parse(rd(p)),
  (a: unknown, b: unknown) => expect(a).toEqual(b)
]
const wrJ = (p: string, v: unknown) => wr(p, `${JSON.stringify(v)}\n`)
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
const baseRec = (ov?: Partial<io.TxRecord>): io.TxRecord => ({
  version: 1,
  txId: io.createTxId(),
  homeIdentity: '10:20',
  status: 'active',
  baseline: mkBase(vSnap),
  surfaces: { 'settings.json': 'pending', 'settings.local.json': 'done' },
  op: null,
  ...ov
})
describe('strict JSON, sync ledger & legacy settings filter', () => {
  it('rejects duplicate keys, lossy numbers in O(N), invalid UTF-8/BOM, and bad ledgers', () => {
    const dups = [
      '{"flag":true,"apiKeyHelper":"custom","apiKeyHelper":"personal"}',
      '{"flag":false,"nested":{"k":1,"k":2}}',
      '{"x":null,"arr":[{"a":1,"\\u0061":2}]}',
      '{"__proto__":1,"__proto__":2}'
    ]
    dups.forEach((b) => expect(() => parse(b)).toThrow('Duplicate key'))
    const nums =
      '1e-999 -1e-400 1e999 9007199254740993 9007199254740992.0 9007199254740992e0 1.0000000000000001 -0'
    nums.split(' ').forEach((n) => expect(() => parse(`{"x":null,"n":${n}}`)).toThrow('Lossy'))
    const t0 = performance.now()
    expect(() => parse(`{"n":1.${'0'.repeat(20_000)}1}`)).toThrow('Lossy number')
    expect(performance.now() - t0).toBeLessThan(50)
    const badRaw = [Buffer.from([0xff, 0xfe]), '\uFEFF\uFEFF{"a":1}']
    badRaw.forEach((b) => expect(() => parse(b)).toThrow('Invalid JSON'))
    expect(() => parse('[1,2]')).toThrow('Expected object')
    const ok = '\uFEFF{"t":true,"f":false,"n":null,"i":9007199254740991,"d":0.1,"arr":["x","x"]}'
    eq(parse(ok), JSON.parse(ok.slice(1)))
    const [dig, sl] = [sha('dark'), (v: unknown) => ({ statusLine: v })]
    const goods = [{}, { theme: dig, ...sl({ copied: dig, pending: true }) }, sl({}), sl(dig)]
    goods.forEach((g) => eq(flt.isValidSyncLedger(g), true))
    const bads = [
      { theme: 'not-a-sha256' },
      { theme: { arbitrary: true } },
      { theme: 42 },
      sl({ copied: 'bad' }),
      sl({ pending: false }),
      sl({ copied: dig, extra: 1 })
    ]
    for (const bad of bads) {
      expect(() => flt.validateSyncLedger(bad)).toThrow('Invalid sync ledger')
      const r = () => plan('settings.json', { theme: 'dark' }, { theme: 'light' }, bad)
      expect(r).toThrow('Invalid sync ledger')
    }
  })
  it('handles missing personal settings.local.json, secret stripping, MCP divergence, and __proto__', () => {
    const [managed, prior] = [{ model: 'mine', theme: 'light' }, { theme: sha('light') }]
    eq(plan('settings.local.json', managed, undefined, prior), { kind: 'skip', outcome: 'absent' })
    const rem = plan('settings.local.json', managed, {}, prior)
    eq(rem.kind, 'replace')
    if (rem.kind !== 'skip') {
      eq([JSON.parse(rem.nextText!), rem.nextRecord], [{ model: 'mine' }, {}])
    }
    const priv = { env: { ANTHROPIC_API_KEY: 'sk-personal' } }
    const del = plan('settings.local.json', priv, priv)
    eq(del, { kind: 'delete', nextRecord: {}, outcome: 'synced' })
    const base = { command: 'npx', args: ['a'] }
    const edited = { command: 'npx', args: ['custom'] }
    const copied = { ...base, headers: { Authorization: 'Bearer p' } }
    const mcp = { copied, editedArgs: { command: 'npx', args: ['orig'] } }
    const env = { ANTHROPIC_API_KEY: 'sk-p', SHARED: 'v1' }
    const personal = { theme: 'dark', apiKeyHelper: '/bin/personal', env, mcpServers: mcp }
    const aEnv = { ...env, ANTHROPIC_AUTH_TOKEN: 'acct-own' }
    const aMcp = { copied, editedArgs: edited }
    const acct = { ...personal, APIKEYHELPER: '/bin/personal', env: aEnv, mcpServers: aMcp }
    const res = plan('settings.json', acct, personal, { theme: sha('dark') })
    eq(res.kind, 'replace')
    if (res.kind !== 'skip') {
      const eEnv = { ANTHROPIC_AUTH_TOKEN: 'acct-own', SHARED: 'v1' }
      const eMcp = { copied: base, editedArgs: edited }
      eq(JSON.parse(res.nextText!), {
        theme: 'dark',
        APIKEYHELPER: '/bin/personal',
        env: eEnv,
        mcpServers: eMcp
      })
    }
    const protoPer = '{"__proto__":{"test":true},"model":"a"}'
    const p1 = plan('settings.json', '{}', protoPer, '{}')
    eq(p1.kind, 'replace')
    if (p1.kind === 'replace') {
      expect(p1.nextText).toContain('"__proto__"')
      expect(p1.nextText).toContain('"model": "a"')
      eq(plan('settings.json', p1.nextText!, protoPer, p1.nextRecord).kind, 'noop')
    }
  })
})
describe('identity-bound cleanup IO, retirement & strict TxRecord schema', () => {
  it('refuses swaps, non-canonical paths, quarantine collisions, and lost-lock retire', async () => {
    const root = makeRoot('orca-cleanup-io-')
    const [parentDir, foreign, parked] = ['acct', 'foreign', 'parked'].map((n) => join(root, n))
    const [txDir, retireDir] = [join(parentDir, '.cleanup-tx'), join(parentDir, '.cleanup-retire')]
    ;[txDir, retireDir, foreign].forEach((d) => fs.mkdirSync(d, { recursive: true }))
    const [parentId, dirId, retireDirId] = await Promise.all(
      [parentDir, txDir, retireDir].map(io.assertRealDir)
    )
    const ctx: io.OwnedTxIdentity = { parentDir, parentId, dir: txDir, dirId }
    const symP = join(root, 'sym-acct')
    fs.symlinkSync(parentDir, symP, 'junction')
    const dotC = { ...ctx, parentDir: `${parentDir}/.`, dir: `${parentDir}/./.cleanup-tx` }
    const symC = { ...ctx, parentDir: symP, dir: join(symP, '.cleanup-tx') }
    eq([await io.verifyOwnedTxPaths(dotC), await io.verifyOwnedTxPaths(symC)], [false, false])
    const [txPath, lockPath] = [join(txDir, 'tx.json'), join(txDir, 'tx.lock')]
    const [fTx, fLock] = [join(foreign, 'tx.json'), join(foreign, 'tx.lock')]
    wr(lockPath, '')
    wr(fTx, 'sentinel-tx')
    wr(fLock, 'sentinel-lock')
    const retire = (txFileId: string, extra?: Partial<io.OwnedTxIdentity>) =>
      io.retireCompletedCleanupTx({ ...ctx, ...extra, txPath, txFileId })
    const swap = () => (fs.renameSync(txDir, parked), fs.symlinkSync(foreign, txDir, 'junction'))
    const restore = () => (rm(txDir), fs.renameSync(parked, txDir))
    const sents = () => [rd(fTx), rd(fLock)]
    const lSt = fs.lstatSync(lockPath, { bigint: true })
    const txId = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    eq(await io.unlinkVerifiedOwnedFile(ctx, lockPath, `${lSt.dev}:${lSt.ino}`), 'mismatch')
    const lost = await retire(txId, { session: { held: () => false } })
    eq([lost, ex(lockPath), ex(txPath)], ['refused', true, true])
    swap()
    eq([await retire(txId), sents()], ['refused', ['sentinel-tx', 'sentinel-lock']])
    rm(txDir)
    fs.mkdirSync(txDir, { recursive: true })
    wr(txPath, 'new-dir-tx')
    wr(lockPath, 'new-dir-lock')
    eq([await retire(txId), rd(txPath), rd(lockPath)], ['refused', 'new-dir-tx', 'new-dir-lock'])
    restore()
    eq([await retire(txId), ex(txPath), ex(lockPath)], ['retired', false, true])
    const holdPath = join(txDir, 's0-hold')
    const { snap: hSnap } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    eq(await io.retireHold(ctx, holdPath, hSnap), 'retired')
    const { snap: hSnap2 } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    wr(holdPath, '{"lateWrite":true}\n')
    const hRes = await io.retireHold(ctx, holdPath, hSnap2)
    eq([hRes, rd(holdPath)], ['conflict', '{"lateWrite":true}\n'])
    const txId2 = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    const realLink = fsp.link
    const spyL = (fn: (b: string) => void) =>
      vi.spyOn(fsp, 'link').mockImplementationOnce(async (a, b) => (fn(String(b)), realLink(a, b)))
    using _l1 = spyL(() => swap())
    eq([await retire(txId2), sents()], ['refused', ['sentinel-tx', 'sentinel-lock']])
    restore()
    const foreignFile = join(root, 'foreign-file.json')
    wr(foreignFile, 'foreign-inode')
    using _l2 = spyL(() => fs.renameSync(foreignFile, txPath))
    eq([await retire(txId2), rd(txPath)], ['refused', 'foreign-inode'])
    const txIdQ = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    let capQ = ''
    using _lQ = spyL((b) => ((capQ = b), wr(b, 'quarantine-foreign')))
    eq([await retire(txIdQ), rd(capQ), ex(txPath)], ['refused', 'quarantine-foreign', true])
    rm(dirname(capQ))
    const txId3 = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    const qItem = join(retireDir, 'item')
    const move = async (a: string, b: string) =>
      ex(b)
        ? ({ ok: false, kind: 'occupied', code: 'EEXIST' } as const)
        : (fs.renameSync(a, b), { ok: true } as const)
    const mvCtx = { ...ctx, retireDir, retireDirId, session: { held: () => true, move } }
    wr(qItem, 'occupied-quarantine')
    eq([await retire(txId3, mvCtx), rd(qItem)], ['refused', 'occupied-quarantine'])
    rm(qItem)
    const realUnl = fsp.unlink
    using _u = vi.spyOn(fsp, 'unlink').mockImplementationOnce(async (t) => (swap(), realUnl(t)))
    eq([await retire(txId3, mvCtx), sents()], ['retired', ['sentinel-tx', 'sentinel-lock']])
  })
  it('enforces 4 MiB cap, O(1) stage slot, failed-restore no-downgrade, and lock', async () => {
    const root = makeRoot('orca-cleanup-verify-')
    const [dataRoot, userHome] = [join(root, 'data'), join(root, 'user')]
    const host = { runtime: 'host', executionHostId: 'local' } as const
    const profile = paths.describeClaudeProfile(dataRoot, 'acct1', host)
    fs.mkdirSync(profile.home, { recursive: true })
    const homeId = await io.assertRealDir(profile.home)
    const [reg, sym, hard, big] = ['reg', 'sym', 'hard', 'big'].map((n) => join(root, `${n}.json`))
    wr(reg, '{}')
    fs.symlinkSync(reg, sym)
    fs.linkSync(reg, hard)
    await expect(io.readVerifiedFile(sym)).rejects.toThrow('Unsafe')
    await expect(io.readVerifiedFile(hard)).rejects.toThrow('Unsafe')
    const bigBuf = Buffer.alloc(io.CLEANUP_MAX_BYTES + 1, 0x20)
    wr(big, bigBuf)
    await expect(io.readVerifiedFile(big)).rejects.toThrow('File too large')
    const bigSt = fs.lstatSync(big, { bigint: true })
    const bigH = createHash('sha256').update(bigBuf).digest('hex')
    eq(await io.verifySlot(big, `${bigSt.dev}:${bigSt.ino}:${bigBuf.length}:${bigH}`), 'mismatch')
    const [tmpF, tmpS] = [join(root, 'sync-fail.tmp'), join(root, 'stat-fail.tmp')]
    const realOpen = fsp.open
    const spyOpen = (patch: (fh: fsp.FileHandle, f: unknown) => void) =>
      vi.spyOn(fsp, 'open').mockImplementation(async (...a) => {
        const fh = await realOpen(...a)
        return (patch(fh, a[1]), fh)
      })
    {
      using _o1 = spyOpen((fh) =>
        vi.spyOn(fh, 'sync').mockRejectedValueOnce(new Error('disk sync'))
      )
      await expect(io.writeExclusiveFile(tmpF, Buffer.from('x'))).rejects.toThrow('disk sync')
      eq(ex(tmpF), false)
    }
    {
      const failS = async () => {
        fs.renameSync(tmpS, `${tmpS}.parked`)
        wr(tmpS, 'foreign-sentinel')
        throw new Error('stat failed')
      }
      using _o2 = spyOpen((fh) => vi.spyOn(fh, 'stat').mockImplementationOnce(failS))
      await expect(io.writeExclusiveFile(tmpS, Buffer.from('x'))).rejects.toThrow('stat fail')
      eq(rd(tmpS), 'foreign-sentinel')
    }
    const mPath = paths.claudeProfileMarkerPath(profile)
    const heldPath = `${mPath}.held`
    const unv = { version: 1, accountId: 'acct1', runtime: 'host' }
    const [v1, v2] = [
      { ...unv, cleanupVersion: 1 },
      { ...unv, cleanupVersion: 2 }
    ]
    const pub = (cv: number, id = homeId) =>
      io.publishClaudeProfileMarker({ profile, cleanupVersion: cv, expectedHomeIdentity: id })
    const realLink = fsp.link
    const eNotsup = () => Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    const rejN = () => Promise.reject(eNotsup())
    using _en = vi.spyOn(fsp, 'link').mockImplementationOnce(async () => (wrJ(mPath, v2), rejN()))
    await expect(pub(1)).rejects.toThrow('unsupported')
    eq(rdJ(mPath), v2)
    {
      const f23 = async (a: fs.PathLike, b: fs.PathLike) =>
        String(b) === mPath ? rejN() : realLink(a, b)
      using _f23 = vi.spyOn(fsp, 'link').mockImplementation(f23)
      await expect(pub(3)).rejects.toThrow('unsupported')
    }
    eq([ex(mPath), rdJ(heldPath)], [false, v2])
    eq([await pub(1), rdJ(mPath), ex(heldPath)], ['preserved-higher', v2, false])
    wrJ(mPath, unv)
    const syncW = paths.prepareClaudeProfileDirectory(dataRoot, profile, userHome)
    {
      let raced = false
      using _rc = vi.spyOn(fsp, 'link').mockImplementation(async (a, b) => {
        if (!raced && String(b) === heldPath) {
          raced = true
          expect(() => syncW.markSetUp(2)).toThrow('locked')
          wrJ(mPath, v2)
        }
        return realLink(a, b)
      })
      eq(await pub(1), 'preserved-higher')
    }
    const listExt = (re: RegExp) => fs.readdirSync(dirname(mPath)).filter((n) => re.test(n))
    eq([rdJ(mPath), listExt(/\.held$/)], [v2, []])
    wrJ(mPath, v1)
    {
      using _sf = spyOpen((fh, f) => {
        if ((Number(f) & fs.constants.O_EXCL) !== 0) {
          vi.spyOn(fh, 'stat').mockRejectedValueOnce(new Error('first stat failed'))
        }
      })
      for (const n of [10, 90]) {
        for (let i = 0; i < n; i++) {
          await expect(pub(2)).rejects.toThrow('first stat')
        }
        expect(listExt(/\.(stage|tmp)$/).length).toBeLessThanOrEqual(1)
      }
    }
    eq([await pub(2), rdJ(mPath), listExt(/\.(stage|tmp)$/)], ['written', v2, []])
    wr(`${mPath}.stage`, 'foreign-stage')
    await expect(pub(3)).rejects.toThrow()
    eq(
      [rd(`${mPath}.stage`), rdJ(mPath), listExt(/\.(stage|tmp)$/).length],
      ['foreign-stage', v2, 1]
    )
    rm(`${mPath}.stage`)
    fs.rmSync(mPath, { force: true })
    expect(await Promise.all([pub(1), pub(2)])).toContain('written')
    eq(rdJ(mPath), v2)
    Array.from({ length: 20 }, (_, i) => wr(join(dirname(mPath), `sib-${i}.txt`), 'x'))
    using rSpy = vi.spyOn(fsp, 'readdir')
    for (let i = 0; i < 10; i++) {
      eq(await pub(2), 'unchanged')
    }
    eq([rSpy.mock.calls.length, listExt(/\.(stage|tmp)$/)], [0, []])
    await expect(pub(3, '999:999')).rejects.toThrow('Home changed')
  })
  it('strictly validates TxRecord schema, canonical dev:ino, and 4 MiB caps', () => {
    const mkOp = (p: Partial<io.ActiveOp> = {}): io.ActiveOp => ({
      surface: 'settings.json',
      kind: 'replace',
      step: 'target',
      stage: 'armed',
      expectedTarget: vSnap,
      expectedSync: 'absent',
      stageSnap: vStage,
      nextSync: { theme: sha('dark') },
      ...p
    })
    const [rep, del] = [
      mkOp(),
      mkOp({ kind: 'delete', stageSnap: undefined, validationDecision: 'pending', nextSync: {} })
    ]
    const both = { 'settings.json': 'pending', 'settings.local.json': 'pending' } as const
    const done = { 'settings.json': 'done', 'settings.local.json': 'done' } as const
    const [s1, s2] = [snap('1:1'), snap('1:2', 10, 'c')]
    const [s9, s10] = [snap('1:9', 10, 'd'), snap('1:10', 12, 'e')]
    const two = (op: io.ActiveOp) => baseRec({ baseline: mkBase(s1, s2), surfaces: both, op })
    const goods = [
      baseRec({ op: rep }),
      baseRec({ op: del }),
      baseRec({ status: 'done', surfaces: done, op: null }),
      two(mkOp({ step: 'sync', expectedTarget: s9, stageSnap: s10 }))
    ]
    goods.forEach((g) => expect(parseTx(g)).not.toBeNull())
    ;['10:020', '010:20'].forEach((id) => eq(parseTx(baseRec({ homeIdentity: id }), id), null))
    const badOp = (op: io.ActiveOp, p: object) => ({ ...baseRec(), op: { ...op, ...p } })
    const bads: unknown[] = [
      baseRec({ status: 'done', surfaces: done, op: rep }),
      baseRec({ status: 'done', op: null }),
      { ...baseRec(), txId: '' },
      baseRec({ homeIdentity: '99:99' }),
      baseRec({ surfaces: done, op: rep }),
      badOp(rep, { kind: 'bogus' }),
      badOp(rep, { stage: 'weird' }),
      badOp(rep, { stageSnap: undefined }),
      badOp(rep, { stageSnap: snap('1:02') }),
      badOp(rep, { nextSync: { bad: { nested: 1 } } }),
      badOp(rep, { expectedTarget: 'absent', expectedSync: vSnap, stageSnap: vSnap }),
      badOp(del, { validationDecision: undefined }),
      badOp(del, { stage: 'committed', validationDecision: 'pending' }),
      badOp(del, { expectedTarget: 'absent' }),
      badOp(del, { stageSnap: vStage }),
      two(mkOp({ expectedTarget: s1, stageSnap: s2 })),
      two(mkOp({ step: 'sync', expectedTarget: s1, stageSnap: s9 })),
      baseRec({ baseline: mkBase(snap('1:2', io.CLEANUP_MAX_BYTES + 1)) }),
      { ...baseRec(), extra: true }
    ]
    bads.forEach((b) => eq(parseTx(b), null))
  })
})
describe('Claude global config lock ordering and non-reentrancy', () => {
  it('rejects re-entrant calls (including aliases) and orders primary before legacy', async () => {
    const root = makeRoot('orca-lock-order-')
    const [p, l] = [join(root, '.claude.json'), join(root, '.config.json')]
    const both = glock.withClaudeGlobalConfigLocks
    wr(p, '{}')
    wr(l, '{}')
    const re = glock.runSerializedForClaudeConfig(p, () =>
      glock.withClaudeGlobalConfigLock(join(root, '.', '.claude.json'), async () => 1)
    )
    await expect(re).rejects.toThrow('deadlock')
    const ps = [
      [p, l],
      [l, p]
    ]
    for (const [held, other] of ps) {
      const rel = await lock(held, { lockfilePath: `${held}.lock`, realpath: false })
      try {
        eq([await both(p, l, async () => 'ran'), ex(`${other}.lock`)], ['locked', false])
      } finally {
        await rel()
      }
    }
    const ran = await both(p, l, async () => {
      await expect(glock.runSerializedForClaudeConfig(p, async () => 1)).rejects.toThrow('deadlock')
      await expect(glock.runSerializedForClaudeConfig(l, async () => 1)).rejects.toThrow('deadlock')
      return 'ok'
    })
    eq([ran, await both(p, p, async () => 'same')], ['ok', 'same'])
  })
})
