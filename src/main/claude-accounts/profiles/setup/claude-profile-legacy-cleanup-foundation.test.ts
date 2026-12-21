import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lock } from '../../../../shared/filesystem/file-lock'
import * as glock from '../../../claude/configuration/claude-global-config-lock'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'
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
const validSnap = `1:2:10:${'a'.repeat(64)}`
const validStageSnap = `1:3:12:${'b'.repeat(64)}`
const validBaseRecord = (overrides?: Partial<io.TxRecord>): io.TxRecord => ({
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
  it('rejects duplicate keys after literals and nested objects, and rejects lossy numbers in O(N)', () => {
    for (const badDup of [
      '{"flag":true,"apiKeyHelper":"custom","apiKeyHelper":"personal"}',
      '{"flag":false,"nested":{"k":1,"k":2}}',
      '{"x":null,"arr":[{"a":1,"\\u0061":2}]}',
      '{"__proto__":1,"__proto__":2}'
    ]) {
      expect(() => flt.parseStrictProfileJson(Buffer.from(badDup))).toThrow('Duplicate key')
    }
    for (const badNum of [
      '{"n":1e-999}',
      '{"n":-1e-400}',
      '{"n":1e999}',
      '{"x":null,"n":9007199254740993}',
      '{"n":9007199254740992.0}',
      '{"n":9007199254740992e0}',
      '{"n":9007199254740993.0}',
      '{"n":1.0000000000000001}',
      '{"n":-0}'
    ]) {
      expect(() => flt.parseStrictProfileJson(Buffer.from(badNum))).toThrow('Lossy number')
    }
    const t0 = performance.now()
    expect(() => flt.parseStrictProfileJson(Buffer.from(`{"n":1.${'0'.repeat(20_000)}1}`))).toThrow(
      'Lossy number'
    )
    expect(performance.now() - t0).toBeLessThan(50)
    expect(() => flt.parseStrictProfileJson(Buffer.from([0xff, 0xfe]))).toThrow('Invalid JSON')
    expect(() => flt.parseStrictProfileJson(Buffer.from('\uFEFF\uFEFF{"a":1}'))).toThrow(
      'Invalid JSON'
    )
    expect(() => flt.parseStrictProfileJson(Buffer.from('[1,2]'))).toThrow('Expected object')
    const ok = '\uFEFF{"t":true,"f":false,"n":null,"i":9007199254740991,"d":0.1,"arr":["x","x"]}'
    expect(flt.parseStrictProfileJson(Buffer.from(ok))).toEqual({
      t: true,
      f: false,
      n: null,
      i: 9007199254740991,
      d: 0.1,
      arr: ['x', 'x']
    })
  })

  it('validates sync ledger entries strictly and rejects arbitrary objects before merge', () => {
    const dig = sha('dark')
    expect(flt.isValidSyncLedger({})).toBe(true)
    expect(flt.isValidSyncLedger({ theme: dig, statusLine: { copied: dig, pending: true } })).toBe(
      true
    )
    expect(flt.isValidSyncLedger({ statusLine: {} })).toBe(true)
    expect(flt.isValidSyncLedger({ statusLine: dig })).toBe(true)
    for (const bad of [
      { theme: 'not-a-sha256' },
      { theme: { arbitrary: true } },
      { theme: 42 },
      { statusLine: { copied: 'bad' } },
      { statusLine: { pending: false } },
      { statusLine: { copied: dig, extra: 1 } }
    ]) {
      expect(() => flt.validateSyncLedger(bad)).toThrow('Invalid sync ledger')
      expect(() =>
        flt.planLegacySettingsMigration(
          'settings.json',
          Buffer.from('{"theme":"dark"}'),
          Buffer.from('{"theme":"light"}'),
          Buffer.from(JSON.stringify(bad)),
          false
        )
      ).toThrow('Invalid sync ledger')
    }
  })
})

describe('legacy settings filter & missing personal settings.local.json rule', () => {
  it('skips absent personal settings.local.json while still applying removals when present', () => {
    const managed = Buffer.from(JSON.stringify({ model: 'mine', theme: 'light' }))
    const priorSync = Buffer.from(JSON.stringify({ theme: sha('light') }))
    expect(
      flt.planLegacySettingsMigration('settings.local.json', managed, undefined, priorSync, false)
    ).toEqual({ kind: 'skip', outcome: 'absent' })

    const removed = flt.planLegacySettingsMigration(
      'settings.local.json',
      managed,
      Buffer.from('{}'),
      priorSync,
      false
    )
    expect(removed.kind).toBe('replace')
    if (removed.kind !== 'skip') {
      expect(JSON.parse(removed.nextText!)).toEqual({ model: 'mine' })
      expect(removed.nextRecord).toEqual({})
    }
    const privLocal = Buffer.from(JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-personal' } }))
    expect(
      flt.planLegacySettingsMigration('settings.local.json', privLocal, privLocal, undefined, false)
    ).toEqual({ kind: 'delete', nextRecord: {}, outcome: 'synced' })
  })

  it('strips exact personal secrets, preserves divergent MCP servers, and keeps __proto__ as own key', () => {
    const personal = {
      theme: 'dark',
      apiKeyHelper: '/bin/personal',
      env: { ANTHROPIC_API_KEY: 'sk-p', SHARED: 'v1' },
      mcpServers: {
        copied: { command: 'npx', args: ['a'], headers: { Authorization: 'Bearer p' } },
        editedArgs: { command: 'npx', args: ['orig'] }
      }
    }
    const account = {
      theme: 'dark',
      apiKeyHelper: '/bin/personal',
      APIKEYHELPER: '/bin/personal',
      env: { ANTHROPIC_API_KEY: 'sk-p', ANTHROPIC_AUTH_TOKEN: 'acct-own', SHARED: 'v1' },
      mcpServers: {
        copied: personal.mcpServers.copied,
        editedArgs: { command: 'npx', args: ['custom'] }
      }
    }
    const plan = flt.planLegacySettingsMigration(
      'settings.json',
      Buffer.from(JSON.stringify(account)),
      Buffer.from(JSON.stringify(personal)),
      Buffer.from(JSON.stringify({ theme: sha('dark') })),
      false
    )
    expect(plan.kind).toBe('replace')
    if (plan.kind !== 'skip') {
      expect(JSON.parse(plan.nextText!)).toEqual({
        theme: 'dark',
        APIKEYHELPER: '/bin/personal',
        env: { ANTHROPIC_AUTH_TOKEN: 'acct-own', SHARED: 'v1' },
        mcpServers: {
          copied: { command: 'npx', args: ['a'] },
          editedArgs: { command: 'npx', args: ['custom'] }
        }
      })
    }
    const protoPer = Buffer.from('{"__proto__":{"test":true},"model":"a"}')
    const p1 = flt.planLegacySettingsMigration(
      'settings.json',
      Buffer.from('{}'),
      protoPer,
      Buffer.from('{}'),
      false
    )
    expect(p1.kind).toBe('replace')
    if (p1.kind === 'replace') {
      expect(p1.nextText).toContain('"__proto__"')
      expect(p1.nextText).toContain('"model": "a"')
      const p2 = flt.planLegacySettingsMigration(
        'settings.json',
        Buffer.from(p1.nextText!),
        protoPer,
        Buffer.from(JSON.stringify(p1.nextRecord)),
        false
      )
      expect(p2.kind).toBe('noop')
    }
  })
})

describe('identity-bound cleanup IO, retirement & strict TxRecord schema', () => {
  it('refuses pre-call and mid-retirement swaps without deleting foreign sentinels or tx.lock', async () => {
    const root = makeRoot('orca-cleanup-io-')
    const [parentDir, foreign, parked] = [
      join(root, 'acct'),
      join(root, 'foreign'),
      join(root, 'parked')
    ]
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
    const lockStat = fs.lstatSync(lockPath, { bigint: true })
    const txFileId = await io.writePrivateJsonAtomic(ctx, txPath, validBaseRecord())

    expect(await io.unlinkVerifiedOwnedFile(ctx, lockPath, `${lockStat.dev}:${lockStat.ino}`)).toBe(
      'mismatch'
    )
    expect(fs.existsSync(lockPath)).toBe(true)

    fs.renameSync(txDir, parked)
    fs.symlinkSync(foreign, txDir, 'junction')
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('refused')
    expect([fs.readFileSync(fTx, 'utf8'), fs.readFileSync(fLock, 'utf8')]).toEqual([
      'sentinel-tx',
      'sentinel-lock'
    ])

    fs.rmSync(txDir, { recursive: true, force: true })
    fs.mkdirSync(txDir, { recursive: true })
    fs.writeFileSync(txPath, 'new-dir-tx')
    fs.writeFileSync(lockPath, 'new-dir-lock')
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('refused')
    expect([fs.readFileSync(txPath, 'utf8'), fs.readFileSync(lockPath, 'utf8')]).toEqual([
      'new-dir-tx',
      'new-dir-lock'
    ])

    fs.rmSync(txDir, { recursive: true, force: true })
    fs.renameSync(parked, txDir)
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('retired')
    expect([fs.existsSync(txPath), fs.existsSync(lockPath)]).toEqual([false, true])

    const holdPath = join(txDir, 's0-hold')
    const { snap } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    expect(await io.retireHold(ctx, holdPath, snap)).toBe('retired')
    expect(fs.existsSync(holdPath)).toBe(false)
    const { snap: snap2 } = await io.writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    fs.writeFileSync(holdPath, '{"lateWrite":true}\n')
    expect(await io.retireHold(ctx, holdPath, snap2)).toBe('conflict')
    expect(fs.readFileSync(holdPath, 'utf8')).toBe('{"lateWrite":true}\n')

    const txId2 = await io.writePrivateJsonAtomic(ctx, txPath, validBaseRecord())
    const realRename = fsp.rename
    using _ren = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      fs.renameSync(txDir, parked)
      fs.symlinkSync(foreign, txDir, 'junction')
      return realRename(from, to)
    })
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId: txId2 })).toBe('refused')
    expect([fs.readFileSync(fTx, 'utf8'), fs.readFileSync(fLock, 'utf8')]).toEqual([
      'sentinel-tx',
      'sentinel-lock'
    ])
    fs.rmSync(txDir, { recursive: true, force: true })
    fs.renameSync(parked, txDir)

    const foreignFile = join(root, 'foreign-file.json')
    fs.writeFileSync(foreignFile, 'foreign-inode')
    using _ren2 = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      fs.renameSync(foreignFile, txPath)
      return realRename(from, to)
    })
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId: txId2 })).toBe('refused')
    expect(fs.readFileSync(txPath, 'utf8')).toBe('foreign-inode')

    const txId3 = await io.writePrivateJsonAtomic(ctx, txPath, validBaseRecord())
    const realUnlink = fsp.unlink
    using _unl = vi.spyOn(fsp, 'unlink').mockImplementationOnce(async (target) => {
      fs.renameSync(txDir, parked)
      fs.symlinkSync(foreign, txDir, 'junction')
      return realUnlink(target)
    })
    expect(await io.retireCompletedCleanupTx({ ...ctx, txPath, txFileId: txId3 })).toBe('retired')
    expect([fs.readFileSync(fTx, 'utf8'), fs.readFileSync(fLock, 'utf8')]).toEqual([
      'sentinel-tx',
      'sentinel-lock'
    ])
  })

  it('enforces 4 MiB ceiling, zero leaked temps, serialized downgrade-safe publish, and zero readdir', async () => {
    const root = makeRoot('orca-cleanup-verify-')
    const profile = describeClaudeProfile(join(root, 'data'), 'acct1', {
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
    const bigSnap = `${bigSt.dev}:${bigSt.ino}:${bigBuf.length}:${createHash('sha256').update(bigBuf).digest('hex')}`
    expect(await io.verifySlot(big, bigSnap)).toBe('mismatch')

    const tmpFail = join(root, 'sync-fail.tmp')
    const realOpen = fsp.open
    using _open = vi.spyOn(fsp, 'open').mockImplementationOnce(async (...args) => {
      const fh = await realOpen(...args)
      vi.spyOn(fh, 'sync').mockRejectedValueOnce(new Error('disk sync failed'))
      return fh
    })
    await expect(io.writeExclusiveFile(tmpFail, Buffer.from('x'))).rejects.toThrow(
      'disk sync failed'
    )
    expect(fs.existsSync(tmpFail)).toBe(false)

    const mPath = claudeProfileMarkerPath(profile)
    const v2 = { version: 1, accountId: 'acct1', runtime: 'host', cleanupVersion: 2 }
    const realLink = fsp.link
    using _link = vi.spyOn(fsp, 'link').mockImplementationOnce(async (from, to) => {
      fs.writeFileSync(mPath, `${JSON.stringify(v2)}\n`)
      return realLink(from, to)
    })
    const pub = (cv: number, id = homeId) =>
      io.publishClaudeProfileMarker({ profile, cleanupVersion: cv, expectedHomeIdentity: id })
    expect(await pub(1)).toBe('preserved-higher')
    expect(JSON.parse(fs.readFileSync(mPath, 'utf8'))).toEqual(v2)
    fs.rmSync(mPath, { force: true })
    expect(await Promise.all([pub(1), pub(2)])).toContain('written')
    expect(JSON.parse(fs.readFileSync(mPath, 'utf8'))).toEqual(v2)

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

  it('strictly validates TxRecord schema, baseline cross-checks, and 4 MiB snapshot caps', () => {
    const activeReplaceOp: io.ActiveOp = {
      surface: 'settings.json',
      kind: 'replace',
      step: 'target',
      stage: 'armed',
      expectedTarget: validSnap,
      expectedSync: 'absent',
      stageSnap: validStageSnap,
      nextSync: { theme: sha('dark') }
    }
    const activeDeleteOp: io.ActiveOp = {
      surface: 'settings.json',
      kind: 'delete',
      step: 'target',
      stage: 'armed',
      expectedTarget: validSnap,
      expectedSync: 'absent',
      validationDecision: 'pending',
      nextSync: {}
    }
    expect(io.parseTxRecord(validBaseRecord({ op: activeReplaceOp }), '10:20')).not.toBeNull()
    expect(io.parseTxRecord(validBaseRecord({ op: activeDeleteOp }), '10:20')).not.toBeNull()
    const done = { 'settings.json': 'done', 'settings.local.json': 'done' } as const
    expect(
      io.parseTxRecord(validBaseRecord({ status: 'done', surfaces: done, op: null }), '10:20')
    ).not.toBeNull()

    const invalidCases: unknown[] = [
      validBaseRecord({ status: 'done', surfaces: done, op: activeReplaceOp }),
      validBaseRecord({ status: 'done', op: null }),
      { ...validBaseRecord(), txId: '' },
      validBaseRecord({ homeIdentity: '99:99' }),
      { ...validBaseRecord(), op: { ...activeReplaceOp, kind: 'bogus' } },
      { ...validBaseRecord(), op: { ...activeReplaceOp, stage: 'weird' } },
      validBaseRecord({ op: { ...activeReplaceOp, stageSnap: undefined } }),
      validBaseRecord({ op: { ...activeDeleteOp, validationDecision: undefined } }),
      validBaseRecord({
        op: { ...activeDeleteOp, stage: 'committed', validationDecision: 'pending' }
      }),
      validBaseRecord({ op: { ...activeDeleteOp, expectedTarget: 'absent' } }),
      validBaseRecord({ op: { ...activeDeleteOp, stageSnap: validStageSnap } }),
      validBaseRecord({ surfaces: done, op: activeReplaceOp }),
      validBaseRecord({ op: { ...activeReplaceOp, nextSync: { bad: { nested: 1 } } } }),
      validBaseRecord({
        op: {
          ...activeReplaceOp,
          expectedTarget: 'absent',
          expectedSync: validSnap,
          stageSnap: validSnap
        }
      }),
      validBaseRecord({
        baseline: {
          'settings.json': {
            target: `1:2:${io.CLEANUP_MAX_BYTES + 1}:${'a'.repeat(64)}`,
            sync: 'absent'
          },
          'settings.local.json': { target: 'absent', sync: 'absent' }
        }
      }),
      { ...validBaseRecord(), extra: true }
    ]
    for (const bad of invalidCases) {
      expect(io.parseTxRecord(bad, '10:20')).toBeNull()
    }
  })
})

describe('Claude global config lock ordering and non-reentrancy', () => {
  it('rejects same-key re-entrant calls (including path aliases) and acquires primary strictly before legacy', async () => {
    const root = makeRoot('orca-lock-order-')
    const [primary, legacy] = [join(root, '.claude.json'), join(root, '.config.json')]
    fs.writeFileSync(primary, '{}')
    fs.writeFileSync(legacy, '{}')

    await expect(
      glock.runSerializedForClaudeConfig(primary, () =>
        glock.withClaudeGlobalConfigLock(join(root, '.', '.claude.json'), async () => 1)
      )
    ).rejects.toThrow('deadlock')

    const relPrimary = await lock(primary, { lockfilePath: `${primary}.lock`, realpath: false })
    try {
      expect(await glock.withClaudeGlobalConfigLocks(primary, legacy, async () => 'ran')).toBe(
        'locked'
      )
      expect(fs.existsSync(`${legacy}.lock`)).toBe(false)
    } finally {
      await relPrimary()
    }
    const relLegacy = await lock(legacy, { lockfilePath: `${legacy}.lock`, realpath: false })
    try {
      expect(await glock.withClaudeGlobalConfigLocks(primary, legacy, async () => 'ran')).toBe(
        'locked'
      )
      expect(fs.existsSync(`${primary}.lock`)).toBe(false)
    } finally {
      await relLegacy()
    }
    const ran = await glock.withClaudeGlobalConfigLocks(primary, legacy, async () => {
      await expect(glock.runSerializedForClaudeConfig(primary, async () => 1)).rejects.toThrow(
        'deadlock'
      )
      await expect(glock.runSerializedForClaudeConfig(legacy, async () => 1)).rejects.toThrow(
        'deadlock'
      )
      return 'ok'
    })
    expect(ran).toBe('ok')
    expect(await glock.withClaudeGlobalConfigLocks(primary, primary, async () => 'same')).toBe(
      'same'
    )
  })
})
