import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lock } from '../../../../shared/filesystem/file-lock'
import {
  runSerializedForClaudeConfig,
  withClaudeGlobalConfigLock,
  withClaudeGlobalConfigLocks
} from '../../../claude/configuration/claude-global-config-lock'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'
import {
  assertRealDir,
  CLEANUP_MAX_BYTES,
  createTxId,
  parseTxRecord,
  publishClaudeProfileMarker,
  readVerifiedFile,
  retireCompletedCleanupTx,
  retireHold,
  unlinkVerifiedOwnedFile,
  writeExclusiveFile,
  writePrivateJsonAtomic,
  type ActiveOp,
  type OwnedTxIdentity,
  type TxRecord
} from './claude-profile-cleanup-io'
import {
  isValidSyncLedger,
  parseStrictProfileJson,
  planLegacySettingsMigration,
  validateSyncLedger
} from './claude-profile-legacy-filter'

const roots: string[] = []
function makeRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of roots.splice(0).toReversed()) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const validSnap = `1:2:10:${'a'.repeat(64)}`
const validStageSnap = `1:3:12:${'b'.repeat(64)}`

function validBaseRecord(overrides?: Partial<TxRecord>): TxRecord {
  return {
    version: 1,
    txId: createTxId(),
    homeIdentity: '10:20',
    status: 'active',
    baseline: {
      'settings.json': { target: validSnap, sync: 'absent' },
      'settings.local.json': { target: 'absent', sync: 'absent' }
    },
    surfaces: { 'settings.json': 'pending', 'settings.local.json': 'done' },
    op: null,
    ...overrides
  }
}

describe('strict JSON & sync ledger validation', () => {
  it('rejects duplicate keys after true/false/null and nested objects, and rejects lossy numbers', () => {
    for (const badDup of [
      '{"flag":true,"apiKeyHelper":"custom","apiKeyHelper":"personal"}',
      '{"flag":false,"nested":{"k":1,"k":2}}',
      '{"x":null,"arr":[{"a":1,"\\u0061":2}]}',
      '{"__proto__":1,"__proto__":2}'
    ]) {
      expect(() => parseStrictProfileJson(Buffer.from(badDup))).toThrow('Duplicate key')
    }
    for (const badNum of [
      '{"n":1e-999}',
      '{"n":-1e-400}',
      '{"n":1e999}',
      '{"x":null,"n":9007199254740993}',
      '{"n":9007199254740993.0}',
      '{"n":1.0000000000000001}',
      '{"n":-0}'
    ]) {
      expect(() => parseStrictProfileJson(Buffer.from(badNum))).toThrow('Lossy number')
    }
    expect(() => parseStrictProfileJson(Buffer.from([0xff, 0xfe]))).toThrow('Invalid JSON')
    expect(() => parseStrictProfileJson(Buffer.from('\uFEFF\uFEFF{"a":1}'))).toThrow('Invalid JSON')
    expect(() => parseStrictProfileJson(Buffer.from('[1,2]'))).toThrow('Expected object')

    expect(
      parseStrictProfileJson(
        Buffer.from(
          '\uFEFF{"t":true,"f":false,"n":null,"i":9007199254740991,"d":0.1,"arr":["x","x"]}'
        )
      )
    ).toEqual({ t: true, f: false, n: null, i: 9007199254740991, d: 0.1, arr: ['x', 'x'] })
  })

  it('validates sync ledger entries strictly and rejects arbitrary objects before merge', () => {
    const dig = sha('dark')
    expect(isValidSyncLedger({})).toBe(true)
    expect(isValidSyncLedger({ theme: dig, statusLine: { copied: dig, pending: true } })).toBe(true)
    expect(isValidSyncLedger({ statusLine: {} })).toBe(true)
    expect(isValidSyncLedger({ statusLine: dig })).toBe(true)

    for (const bad of [
      { theme: 'not-a-sha256' },
      { theme: { arbitrary: true } },
      { theme: 42 },
      { statusLine: { copied: 'bad' } },
      { statusLine: { pending: false } },
      { statusLine: { copied: dig, extra: 1 } }
    ]) {
      expect(() => validateSyncLedger(bad)).toThrow('Invalid sync ledger')
      expect(() =>
        planLegacySettingsMigration(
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
  it('skips and preserves managed settings.local.json and baseline when personal local file is absent', () => {
    const managed = Buffer.from(JSON.stringify({ model: 'mine', theme: 'light' }))
    const priorSync = Buffer.from(JSON.stringify({ theme: sha('light') }))
    expect(
      planLegacySettingsMigration('settings.local.json', managed, undefined, priorSync, false)
    ).toEqual({
      kind: 'skip',
      outcome: 'absent'
    })

    // When a personal local file DOES exist (even empty), valid shared removals still apply.
    const removed = planLegacySettingsMigration(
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

    // Exact raw personal copy with only private keys produces a delete plan.
    const privLocal = Buffer.from(JSON.stringify({ env: { ANTHROPIC_API_KEY: 'sk-personal' } }))
    expect(
      planLegacySettingsMigration('settings.local.json', privLocal, privLocal, undefined, false)
    ).toEqual({
      kind: 'delete',
      nextRecord: {},
      outcome: 'synced'
    })
  })

  it('strips exact copied personal secrets and preserves divergent MCP servers without private fields', () => {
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
    const plan = planLegacySettingsMigration(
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
  })
})

describe('identity-bound cleanup IO, retirement & strict TxRecord schema', () => {
  it('refuses to delete foreign sentinels through swapped symlink or replacement directory and never unlinks tx.lock', async () => {
    const root = makeRoot('orca-cleanup-io-')
    const parentDir = join(root, 'acct')
    const txDir = join(parentDir, '.cleanup-tx')
    mkdirSync(txDir, { recursive: true })
    const [parentId, dirId] = await Promise.all([assertRealDir(parentDir), assertRealDir(txDir)])
    const ctx: OwnedTxIdentity = { parentDir, parentId, dir: txDir, dirId }
    const txPath = join(txDir, 'tx.json')
    const lockPath = join(txDir, 'tx.lock')
    writeFileSync(lockPath, '')
    const lockStat = lstatSync(lockPath, { bigint: true })
    const txFileId = await writePrivateJsonAtomic(ctx, txPath, validBaseRecord())

    // Never unlinks tx.lock even with verified identity.
    expect(await unlinkVerifiedOwnedFile(ctx, lockPath, `${lockStat.dev}:${lockStat.ino}`)).toBe(
      'mismatch'
    )
    expect(existsSync(lockPath)).toBe(true)

    // Swap .cleanup-tx for a symlink pointing to a foreign directory with sentinels.
    const foreign = join(root, 'foreign')
    mkdirSync(foreign, { recursive: true })
    const [fTx, fLock] = [join(foreign, 'tx.json'), join(foreign, 'tx.lock')]
    writeFileSync(fTx, 'sentinel-tx')
    writeFileSync(fLock, 'sentinel-lock')
    const parked = join(root, 'parked-tx')
    renameSync(txDir, parked)
    symlinkSync(foreign, txDir, 'junction')

    expect(await retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('refused')
    expect(readFileSync(fTx, 'utf8')).toBe('sentinel-tx')
    expect(readFileSync(fLock, 'utf8')).toBe('sentinel-lock')

    // Swap .cleanup-tx for a brand-new real directory (different inode) with sentinels.
    rmSync(txDir, { recursive: true, force: true })
    mkdirSync(txDir, { recursive: true })
    writeFileSync(txPath, 'new-dir-tx')
    writeFileSync(lockPath, 'new-dir-lock')
    expect(await retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('refused')
    expect(readFileSync(txPath, 'utf8')).toBe('new-dir-tx')
    expect(readFileSync(lockPath, 'utf8')).toBe('new-dir-lock')

    // Restore owned directory: retirement unlinks verified tx.json while keeping tx.lock intact.
    rmSync(txDir, { recursive: true, force: true })
    renameSync(parked, txDir)
    expect(await retireCompletedCleanupTx({ ...ctx, txPath, txFileId })).toBe('retired')
    expect(existsSync(txPath)).toBe(false)
    expect(existsSync(lockPath)).toBe(true)

    // retireHold unlinks unchanged owned hold, retains modified hold as conflict.
    const holdPath = join(txDir, 's0-hold')
    const { snap } = await writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    expect(await retireHold(ctx, holdPath, snap)).toBe('retired')
    expect(existsSync(holdPath)).toBe(false)

    const { snap: snap2 } = await writeExclusiveFile(holdPath, Buffer.from('{"a":1}\n'))
    writeFileSync(holdPath, '{"lateWrite":true}\n')
    expect(await retireHold(ctx, holdPath, snap2)).toBe('conflict')
    expect(readFileSync(holdPath, 'utf8')).toBe('{"lateWrite":true}\n')
  })

  it('rejects symlinks, hardlinks, oversized files, and never downgrades higher profile marker version', async () => {
    const root = makeRoot('orca-cleanup-verify-')
    const dataRoot = join(root, 'data')
    const profile = describeClaudeProfile(dataRoot, 'acct1', {
      runtime: 'host',
      executionHostId: 'local'
    })
    mkdirSync(profile.home, { recursive: true })
    const homeId = await assertRealDir(profile.home)

    const regular = join(root, 'reg.json')
    writeFileSync(regular, '{}')
    const sym = join(root, 'sym.json')
    symlinkSync(regular, sym)
    await expect(readVerifiedFile(sym)).rejects.toThrow('Unsafe')
    const hard = join(root, 'hard.json')
    linkSync(regular, hard)
    await expect(readVerifiedFile(hard)).rejects.toThrow('Unsafe')
    const big = join(root, 'big.json')
    writeFileSync(big, Buffer.alloc(CLEANUP_MAX_BYTES + 1, 0x20))
    await expect(readVerifiedFile(big)).rejects.toThrow('File too large')

    // Identity-safe async marker publisher.
    expect(
      await publishClaudeProfileMarker({ profile, cleanupVersion: 1, expectedHomeIdentity: homeId })
    ).toBe('written')
    expect(
      await publishClaudeProfileMarker({ profile, cleanupVersion: 1, expectedHomeIdentity: homeId })
    ).toBe('unchanged')
    const mPath = claudeProfileMarkerPath(profile)
    const v2 = { version: 1, accountId: 'acct1', runtime: 'host', cleanupVersion: 2 }
    writeFileSync(mPath, `${JSON.stringify(v2)}\n`)
    expect(
      await publishClaudeProfileMarker({ profile, cleanupVersion: 1, expectedHomeIdentity: homeId })
    ).toBe('preserved-higher')
    expect(JSON.parse(readFileSync(mPath, 'utf8'))).toEqual(v2)

    await expect(
      publishClaudeProfileMarker({ profile, cleanupVersion: 3, expectedHomeIdentity: '999:999' })
    ).rejects.toThrow('Home changed')
  })

  it('strictly validates TxRecord schema and rejects inconsistent status, op, kind, stage, and validationDecision', () => {
    const activeReplaceOp: ActiveOp = {
      surface: 'settings.json',
      kind: 'replace',
      step: 'target',
      stage: 'armed',
      expectedTarget: validSnap,
      expectedSync: 'absent',
      stageSnap: validStageSnap,
      nextSync: { theme: sha('dark') }
    }
    const activeDeleteOp: ActiveOp = {
      surface: 'settings.json',
      kind: 'delete',
      step: 'target',
      stage: 'armed',
      expectedTarget: validSnap,
      expectedSync: 'absent',
      validationDecision: 'pending',
      nextSync: {}
    }
    expect(parseTxRecord(validBaseRecord({ op: activeReplaceOp }), '10:20')).not.toBeNull()
    expect(parseTxRecord(validBaseRecord({ op: activeDeleteOp }), '10:20')).not.toBeNull()
    expect(
      parseTxRecord(
        validBaseRecord({
          status: 'done',
          surfaces: { 'settings.json': 'done', 'settings.local.json': 'done' },
          op: null
        }),
        '10:20'
      )
    ).not.toBeNull()

    const invalidCases: unknown[] = [
      // status === 'done' while op !== null or surface still pending
      validBaseRecord({
        status: 'done',
        surfaces: { 'settings.json': 'done', 'settings.local.json': 'done' },
        op: activeReplaceOp
      }),
      validBaseRecord({ status: 'done', op: null }),
      // missing / bad txId or wrong homeIdentity
      { ...validBaseRecord(), txId: '' },
      validBaseRecord({ homeIdentity: '99:99' }),
      // invalid kind / stage / missing stageSnap / bad delete validationDecision
      { ...validBaseRecord(), op: { ...activeReplaceOp, kind: 'bogus' } },
      { ...validBaseRecord(), op: { ...activeReplaceOp, stage: 'weird' } },
      validBaseRecord({ op: { ...activeReplaceOp, stageSnap: undefined } }),
      validBaseRecord({ op: { ...activeDeleteOp, validationDecision: undefined } }),
      validBaseRecord({
        op: { ...activeDeleteOp, stage: 'committed', validationDecision: 'pending' }
      }),
      validBaseRecord({ op: { ...activeDeleteOp, expectedTarget: 'absent' } }),
      validBaseRecord({ op: { ...activeDeleteOp, stageSnap: validStageSnap } }),
      // active op targeting a surface already marked done, or arbitrary nextSync
      validBaseRecord({
        surfaces: { 'settings.json': 'done', 'settings.local.json': 'done' },
        op: activeReplaceOp
      }),
      validBaseRecord({ op: { ...activeReplaceOp, nextSync: { bad: { nested: 1 } } } }),
      // extra unknown top-level field
      { ...validBaseRecord(), extra: true }
    ]
    for (const bad of invalidCases) {
      expect(parseTxRecord(bad, '10:20')).toBeNull()
    }
  })
})

describe('Claude global config lock ordering and non-reentrancy', () => {
  it('rejects same-key re-entrant calls (including path aliases) and acquires primary strictly before legacy', async () => {
    const root = makeRoot('orca-lock-order-')
    const [primary, legacy] = [join(root, '.claude.json'), join(root, '.config.json')]
    writeFileSync(primary, '{}')
    writeFileSync(legacy, '{}')

    await expect(
      runSerializedForClaudeConfig(primary, () =>
        withClaudeGlobalConfigLock(join(root, '.', '.claude.json'), async () => 1)
      )
    ).rejects.toThrow('deadlock')

    // Holding primary externally must return 'locked' without touching legacy.
    const relPrimary = await lock(primary, { lockfilePath: `${primary}.lock`, realpath: false })
    try {
      expect(await withClaudeGlobalConfigLocks(primary, legacy, async () => 'ran')).toBe('locked')
      expect(existsSync(`${legacy}.lock`)).toBe(false)
    } finally {
      await relPrimary()
    }

    // Holding legacy externally must acquire & release primary cleanly and return 'locked'.
    const relLegacy = await lock(legacy, { lockfilePath: `${legacy}.lock`, realpath: false })
    try {
      expect(await withClaudeGlobalConfigLocks(primary, legacy, async () => 'ran')).toBe('locked')
      expect(existsSync(`${primary}.lock`)).toBe(false)
    } finally {
      await relLegacy()
    }

    // Dual lock holds both keys and same-path call works without self-deadlock.
    const ran = await withClaudeGlobalConfigLocks(primary, legacy, async () => {
      await expect(runSerializedForClaudeConfig(primary, async () => 1)).rejects.toThrow('deadlock')
      await expect(runSerializedForClaudeConfig(legacy, async () => 1)).rejects.toThrow('deadlock')
      return 'ok'
    })
    expect(ran).toBe('ok')
    expect(await withClaudeGlobalConfigLocks(primary, primary, async () => 'same')).toBe('same')
  })
})
