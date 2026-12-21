import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lock } from '../../../../shared/filesystem/file-lock'
import * as glock from '../../../claude/configuration/claude-global-config-lock'
import {
  claudeProfileMarkerPath,
  describeClaudeProfile,
  prepareClaudeProfileDirectory
} from '../claude-profile-paths'
import * as io from './claude-profile-cleanup-io'
import * as flt from './claude-profile-legacy-filter'

const roots: string[] = []
const makeRoot = (p: string) => {
  const dir = fs.mkdtempSync(join(tmpdir(), p))
  return (roots.push(dir), dir)
}
afterEach(() => {
  for (const dir of roots.splice(0).toReversed()) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const snap = (id: string, sz = 10, c = 'a') => `${id}:${sz}:${c.repeat(64)}`
const rd = (p: string) => fs.readFileSync(p, 'utf8')
const rdJ = (p: string) => JSON.parse(rd(p))
const wrJ = (p: string, v: unknown) => fs.writeFileSync(p, `${JSON.stringify(v)}\n`)
const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true })
const toBuf = (v: unknown) =>
  v === undefined ? undefined : Buffer.from(typeof v === 'string' ? v : JSON.stringify(v))
const parse = (s: string | Buffer) =>
  flt.parseStrictProfileJson(Buffer.isBuffer(s) ? s : Buffer.from(s))
const plan = (s: flt.LegacySurface, c?: unknown, p?: unknown, y?: unknown, d = false) =>
  flt.planLegacySettingsMigration(s, toBuf(c), toBuf(p), toBuf(y), d)
const parseTx = (r: unknown) => io.parseTxRecord(r, '10:20')
const [validSnap, validStageSnap] = [snap('1:2'), snap('1:3', 12, 'b')]
const baseRec = (overrides?: Partial<io.TxRecord>): io.TxRecord => ({
  version: 1,
  txId: io.createTxId(),
  homeIdentity: '10:20',
  status: 'active',
  baseline: {
    'settings.json': { target: validSnap, sync: 'absent' },
    'settings.local.json': { target: 'absent', sync: 'absent' }
  },
  surfaces: { 'settings.json': 'pending', 'settings.local.json': 'done' },
  op: null,
  ...overrides
})
describe('strict JSON & sync ledger validation', () => {
  it('rejects duplicate keys, lossy numbers in O(N), and invalid UTF-8/BOM', () => {
    for (const badDup of [
      '{"flag":true,"apiKeyHelper":"custom","apiKeyHelper":"personal"}',
      '{"flag":false,"nested":{"k":1,"k":2}}',
      '{"x":null,"arr":[{"a":1,"\\u0061":2}]}',
      '{"__proto__":1,"__proto__":2}'
    ]) {
      expect(() => parse(badDup)).toThrow('Duplicate key')
    }
    const badNums =
      '1e-999 -1e-400 1e999 9007199254740993 9007199254740992.0 9007199254740992e0 1.0000000000000001 -0'
    for (const n of badNums.split(' ')) {
      expect(() => parse(`{"x":null,"n":${n}}`)).toThrow('Lossy number')
    }
    const t0 = performance.now()
    expect(() => parse(`{"n":1.${'0'.repeat(20_000)}1}`)).toThrow('Lossy number')
    expect(performance.now() - t0).toBeLessThan(50)
    expect(() => parse(Buffer.from([0xff, 0xfe]))).toThrow('Invalid JSON')
    expect(() => parse('\uFEFF\uFEFF{"a":1}')).toThrow('Invalid JSON')
    expect(() => parse('[1,2]')).toThrow('Expected object')
    const ok = '\uFEFF{"t":true,"f":false,"n":null,"i":9007199254740991,"d":0.1,"arr":["x","x"]}'
    expect(parse(ok)).toEqual(JSON.parse(ok.slice(1)))
  })
  it('validates sync ledger entries strictly and rejects arbitrary objects before merge', () => {
    const dig = sha('dark')
    for (const ok of [
      {},
      { theme: dig, statusLine: { copied: dig, pending: true } },
      { statusLine: {} },
      { statusLine: dig }
    ]) {
      expect(flt.isValidSyncLedger(ok)).toBe(true)
    }
    for (const bad of [
      { theme: 'not-a-sha256' },
      { theme: { arbitrary: true } },
      { theme: 42 },
      { statusLine: { copied: 'bad' } },
      { statusLine: { pending: false } },
      { statusLine: { copied: dig, extra: 1 } }
    ]) {
      expect(() => flt.validateSyncLedger(bad)).toThrow('Invalid sync ledger')
      expect(() => plan('settings.json', { theme: 'dark' }, { theme: 'light' }, bad)).toThrow(
        'Invalid sync ledger'
      )
    }
  })
})

describe('legacy settings filter & missing personal settings.local.json rule', () => {
  it('skips absent personal settings.local.json while still applying removals when present', () => {
    const [managed, priorSync] = [{ model: 'mine', theme: 'light' }, { theme: sha('light') }]
    expect(plan('settings.local.json', managed, undefined, priorSync)).toEqual({
      kind: 'skip',
      outcome: 'absent'
    })
    const removed = plan('settings.local.json', managed, {}, priorSync)
    expect(removed.kind).toBe('replace')
    if (removed.kind !== 'skip') {
      expect([JSON.parse(removed.nextText!), removed.nextRecord]).toEqual([{ model: 'mine' }, {}])
    }
    const priv = { env: { ANTHROPIC_API_KEY: 'sk-personal' } }
    expect(plan('settings.local.json', priv, priv)).toEqual({
      kind: 'delete',
      nextRecord: {},
      outcome: 'synced'
    })
  })

  it('strips exact personal secrets, preserves divergent MCP servers, and keeps __proto__ as own key', () => {
    const [copiedBase, edited] = [
      { command: 'npx', args: ['a'] },
      { command: 'npx', args: ['custom'] }
    ]
    const copied = { ...copiedBase, headers: { Authorization: 'Bearer p' } }
    const personal = {
      theme: 'dark',
      apiKeyHelper: '/bin/personal',
      env: { ANTHROPIC_API_KEY: 'sk-p', SHARED: 'v1' },
      mcpServers: { copied, editedArgs: { command: 'npx', args: ['orig'] } }
    }
    const account = {
      ...personal,
      APIKEYHELPER: '/bin/personal',
      env: { ...personal.env, ANTHROPIC_AUTH_TOKEN: 'acct-own' },
      mcpServers: { copied, editedArgs: edited }
    }
    const res = plan('settings.json', account, personal, { theme: sha('dark') })
    expect(res.kind).toBe('replace')
    if (res.kind !== 'skip') {
      expect(JSON.parse(res.nextText!)).toEqual({
        theme: 'dark',
        APIKEYHELPER: '/bin/personal',
        env: { ANTHROPIC_AUTH_TOKEN: 'acct-own', SHARED: 'v1' },
        mcpServers: { copied: copiedBase, editedArgs: edited }
      })
    }
    const protoPer = '{"__proto__":{"test":true},"model":"a"}'
    const p1 = plan('settings.json', '{}', protoPer, '{}')
    expect(p1.kind).toBe('replace')
    if (p1.kind === 'replace') {
      expect([p1.nextText, p1.nextText]).toEqual([
        expect.stringContaining('"__proto__"'),
        expect.stringContaining('"model": "a"')
      ])
      expect(plan('settings.json', p1.nextText!, protoPer, p1.nextRecord).kind).toBe('noop')
    }
  })
})

describe('identity-bound cleanup IO, retirement & strict TxRecord schema', () => {
  it('refuses swaps and lost-lock retirement without deleting foreign sentinels or tx.lock', async () => {
    const root = makeRoot('orca-cleanup-io-')
    const [parentDir, foreign, parked] = ['acct', 'foreign', 'parked'].map((n) => join(root, n))
    const txDir = join(parentDir, '.cleanup-tx')
    fs.mkdirSync(txDir, { recursive: true })
    fs.mkdirSync(foreign, { recursive: true })
    const [parentId, dirId] = await Promise.all([
      io.assertRealDir(parentDir),
      io.assertRealDir(txDir)
    ])
    const ctx: io.OwnedTxIdentity = { parentDir, parentId, dir: txDir, dirId }
    const [txPath, lockPath] = [join(txDir, 'tx.json'), join(txDir, 'tx.lock')]
    const [fTx, fLock] = [join(foreign, 'tx.json'), join(foreign, 'tx.lock')]
    fs.writeFileSync(lockPath, '')
    fs.writeFileSync(fTx, 'sentinel-tx')
    fs.writeFileSync(fLock, 'sentinel-lock')
    const retire = (txFileId: string, extra?: Partial<io.OwnedTxIdentity>) =>
      io.retireCompletedCleanupTx({ ...ctx, ...extra, txPath, txFileId })
    const swapToForeign = () => {
      fs.renameSync(txDir, parked)
      fs.symlinkSync(foreign, txDir, 'junction')
    }
    const restoreDir = () => {
      rm(txDir)
      fs.renameSync(parked, txDir)
    }
    const sentinels = () => [rd(fTx), rd(fLock)]
    const lockStat = fs.lstatSync(lockPath, { bigint: true })
    const txFileId = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    expect(await io.unlinkVerifiedOwnedFile(ctx, lockPath, `${lockStat.dev}:${lockStat.ino}`)).toBe(
      'mismatch'
    )
    expect(await retire(txFileId, { session: { held: () => false } })).toBe('refused')
    expect([fs.existsSync(lockPath), fs.existsSync(txPath)]).toEqual([true, true])
    swapToForeign()
    expect(await retire(txFileId)).toBe('refused')
    expect(sentinels()).toEqual(['sentinel-tx', 'sentinel-lock'])
    rm(txDir)
    fs.mkdirSync(txDir, { recursive: true })
    fs.writeFileSync(txPath, 'new-dir-tx')
    fs.writeFileSync(lockPath, 'new-dir-lock')
    expect(await retire(txFileId)).toBe('refused')
    expect([rd(txPath), rd(lockPath)]).toEqual(['new-dir-tx', 'new-dir-lock'])
    restoreDir()
    expect(await retire(txFileId)).toBe('retired')
    expect([fs.existsSync(txPath), fs.existsSync(lockPath)]).toEqual([false, true])
    const holdPath = join(txDir, 's0-hold')
    const { snap: hSnap } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    expect(await io.retireHold(ctx, holdPath, hSnap)).toBe('retired')
    const { snap: hSnap2 } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    fs.writeFileSync(holdPath, '{"lateWrite":true}\n')
    expect(await io.retireHold(ctx, holdPath, hSnap2)).toBe('conflict')
    expect(rd(holdPath)).toBe('{"lateWrite":true}\n')
    const txId2 = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    const realRename = fsp.rename
    using _ren = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      swapToForeign()
      return realRename(from, to)
    })
    expect(await retire(txId2)).toBe('refused')
    expect(sentinels()).toEqual(['sentinel-tx', 'sentinel-lock'])
    restoreDir()
    const foreignFile = join(root, 'foreign-file.json')
    fs.writeFileSync(foreignFile, 'foreign-inode')
    using _ren2 = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      fs.renameSync(foreignFile, txPath)
      return realRename(from, to)
    })
    expect(await retire(txId2)).toBe('refused')
    expect(rd(txPath)).toBe('foreign-inode')
    const txId3 = await io.writePrivateJsonAtomic(ctx, txPath, baseRec())
    const realUnlink = fsp.unlink
    using _unl = vi.spyOn(fsp, 'unlink').mockImplementationOnce(async (target) => {
      swapToForeign()
      return realUnlink(target)
    })
    expect(await retire(txId3)).toBe('retired')
    expect(sentinels()).toEqual(['sentinel-tx', 'sentinel-lock'])
  })
  it('enforces 4 MiB ceiling, safe temp cleanup, shared lock, no-ENOTSUP overwrite, and zero stranded v2', async () => {
    const root = makeRoot('orca-cleanup-verify-')
    const [dataRoot, userHome] = [join(root, 'data'), join(root, 'user')]
    const profile = describeClaudeProfile(dataRoot, 'acct1', {
      runtime: 'host',
      executionHostId: 'local'
    })
    fs.mkdirSync(profile.home, { recursive: true })
    const homeId = await io.assertRealDir(profile.home)
    const [reg, sym, hard, big] = ['reg', 'sym', 'hard', 'big'].map((n) => join(root, `${n}.json`))
    fs.writeFileSync(reg, '{}')
    fs.symlinkSync(reg, sym)
    fs.linkSync(reg, hard)
    await expect(io.readVerifiedFile(sym)).rejects.toThrow('Unsafe')
    await expect(io.readVerifiedFile(hard)).rejects.toThrow('Unsafe')
    const bigBuf = Buffer.alloc(io.CLEANUP_MAX_BYTES + 1, 0x20)
    fs.writeFileSync(big, bigBuf)
    await expect(io.readVerifiedFile(big)).rejects.toThrow('File too large')
    const bigSt = fs.lstatSync(big, { bigint: true })
    const bigHash = createHash('sha256').update(bigBuf).digest('hex')
    expect(await io.verifySlot(big, `${bigSt.dev}:${bigSt.ino}:${bigBuf.length}:${bigHash}`)).toBe(
      'mismatch'
    )
    const [tmpFail, tmpStatFail] = [join(root, 'sync-fail.tmp'), join(root, 'stat-fail.tmp')]
    const realOpen = fsp.open
    using _open = vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args) => {
      const fh = await realOpen(...args)
      vi.spyOn(fh, 'sync').mockRejectedValueOnce(new Error('disk sync failed'))
      return fh
    })
    await expect(io.writeExclusiveFile(tmpFail, Buffer.from('x'))).rejects.toThrow('disk sync')
    expect(fs.existsSync(tmpFail)).toBe(false)
    using _open2 = vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args) => {
      const fh = await realOpen(...args)
      vi.spyOn(fh, 'stat').mockImplementationOnce(async () => {
        fs.renameSync(tmpStatFail, `${tmpStatFail}.parked`)
        fs.writeFileSync(tmpStatFail, 'foreign-sentinel')
        throw new Error('stat failed')
      })
      return fh
    })
    await expect(io.writeExclusiveFile(tmpStatFail, Buffer.from('x'))).rejects.toThrow('stat fail')
    expect(rd(tmpStatFail)).toBe('foreign-sentinel')
    const mPath = claudeProfileMarkerPath(profile)
    const unv = { version: 1, accountId: 'acct1', runtime: 'host' }
    const [v1, v2] = [
      { ...unv, cleanupVersion: 1 },
      { ...unv, cleanupVersion: 2 }
    ]
    const pub = (cv: number, id = homeId) =>
      io.publishClaudeProfileMarker({ profile, cleanupVersion: cv, expectedHomeIdentity: id })
    using _enotsup = vi.spyOn(fsp, 'link').mockImplementationOnce(async () => {
      wrJ(mPath, v2)
      throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' })
    })
    await expect(pub(1)).rejects.toThrow('unsupported')
    expect(rdJ(mPath)).toEqual(v2)
    wrJ(mPath, unv)
    const syncWriter = prepareClaudeProfileDirectory(dataRoot, profile, userHome)
    const realRename = fsp.rename
    using _race = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      expect(() => syncWriter.markSetUp(2)).toThrow('locked')
      wrJ(mPath, v2)
      await realRename(from, to)
      wrJ(mPath, v1)
    })
    expect(await pub(1)).toBe('preserved-higher')
    expect(rdJ(mPath)).toEqual(v2)
    expect(fs.readdirSync(dirname(mPath)).filter((n) => n.endsWith('.held'))).toEqual([])
    fs.rmSync(mPath, { force: true })
    expect(await Promise.all([pub(1), pub(2)])).toContain('written')
    expect(rdJ(mPath)).toEqual(v2)
    for (let i = 0; i < 20; i++) {
      fs.writeFileSync(join(dirname(mPath), `sib-${i}.txt`), 'x')
    }
    using readdirSpy = vi.spyOn(fsp, 'readdir')
    for (let i = 0; i < 10; i++) {
      expect(await pub(2)).toBe('unchanged')
    }
    expect(readdirSpy).not.toHaveBeenCalled()
    expect(fs.readdirSync(dirname(mPath)).filter((n) => n.endsWith('.tmp'))).toEqual([])
    await expect(pub(3, '999:999')).rejects.toThrow('Home changed')
  })

  it('strictly validates TxRecord schema, cross-surface baseline separation, and 4 MiB caps', () => {
    const mkOp = (p: Partial<io.ActiveOp>): io.ActiveOp => ({
      surface: 'settings.json',
      kind: 'replace',
      step: 'target',
      stage: 'armed',
      expectedTarget: validSnap,
      expectedSync: 'absent',
      stageSnap: validStageSnap,
      nextSync: { theme: sha('dark') },
      ...p
    })
    const rep = mkOp({})
    const del = mkOp({
      kind: 'delete',
      stageSnap: undefined,
      validationDecision: 'pending',
      nextSync: {}
    })
    const both = { 'settings.json': 'pending', 'settings.local.json': 'pending' } as const
    const [s1, s2, s9, s10] = [
      snap('1:1'),
      snap('1:2', 10, 'c'),
      snap('1:9', 10, 'd'),
      snap('1:10', 12, 'e')
    ]
    const twoB = {
      'settings.json': { target: s1, sync: 'absent' },
      'settings.local.json': { target: s2, sync: 'absent' }
    }
    const done = { 'settings.json': 'done', 'settings.local.json': 'done' } as const
    const two = (op: io.ActiveOp) => baseRec({ baseline: twoB, surfaces: both, op })
    const bigBase = {
      'settings.json': { target: snap('1:2', io.CLEANUP_MAX_BYTES + 1), sync: 'absent' },
      'settings.local.json': { target: 'absent', sync: 'absent' }
    }
    for (const good of [
      baseRec({ op: rep }),
      baseRec({ op: del }),
      baseRec({ status: 'done', surfaces: done, op: null }),
      two(mkOp({ step: 'sync', expectedTarget: s9, stageSnap: s10 }))
    ]) {
      expect(parseTx(good)).not.toBeNull()
    }
    const bads: unknown[] = [
      baseRec({ status: 'done', surfaces: done, op: rep }),
      baseRec({ status: 'done', op: null }),
      { ...baseRec(), txId: '' },
      baseRec({ homeIdentity: '99:99' }),
      { ...baseRec(), op: { ...rep, kind: 'bogus' } },
      { ...baseRec(), op: { ...rep, stage: 'weird' } },
      baseRec({ op: mkOp({ stageSnap: undefined }) }),
      baseRec({ op: { ...del, validationDecision: undefined } }),
      baseRec({ op: { ...del, stage: 'committed', validationDecision: 'pending' } }),
      baseRec({ op: { ...del, expectedTarget: 'absent' } }),
      baseRec({ op: { ...del, stageSnap: validStageSnap } }),
      baseRec({ surfaces: done, op: rep }),
      baseRec({ op: mkOp({ nextSync: { bad: { nested: 1 } } }) }),
      baseRec({
        op: mkOp({ expectedTarget: 'absent', expectedSync: validSnap, stageSnap: validSnap })
      }),
      two(mkOp({ expectedTarget: s1, stageSnap: s2 })),
      two(mkOp({ step: 'sync', expectedTarget: s1, stageSnap: s9 })),
      baseRec({ baseline: bigBase }),
      { ...baseRec(), extra: true }
    ]
    for (const bad of bads) {
      expect(parseTx(bad)).toBeNull()
    }
  })
})

describe('Claude global config lock ordering and non-reentrancy', () => {
  it('rejects same-key re-entrant calls (including path aliases) and acquires primary strictly before legacy', async () => {
    const root = makeRoot('orca-lock-order-')
    const [p, l] = [join(root, '.claude.json'), join(root, '.config.json')]
    const [ser, one, both] = [
      glock.runSerializedForClaudeConfig,
      glock.withClaudeGlobalConfigLock,
      glock.withClaudeGlobalConfigLocks
    ]
    fs.writeFileSync(p, '{}')
    fs.writeFileSync(l, '{}')
    await expect(ser(p, () => one(join(root, '.', '.claude.json'), async () => 1))).rejects.toThrow(
      'deadlock'
    )
    for (const [held, other] of [
      [p, l],
      [l, p]
    ]) {
      const rel = await lock(held, { lockfilePath: `${held}.lock`, realpath: false })
      try {
        expect(await both(p, l, async () => 'ran')).toBe('locked')
        expect(fs.existsSync(`${other}.lock`)).toBe(false)
      } finally {
        await rel()
      }
    }
    const ran = await both(p, l, async () => {
      await expect(ser(p, async () => 1)).rejects.toThrow('deadlock')
      await expect(ser(l, async () => 1)).rejects.toThrow('deadlock')
      return 'ok'
    })
    expect([ran, await both(p, p, async () => 'same')]).toEqual(['ok', 'same'])
  })
})
