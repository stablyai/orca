import { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { PipedProcessSpawner } from '@orca/process-host/process-spec'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeFileLockBinaryPath } from '../../../filesystem/native-file-lock-binary'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'
import type { CleanupOptions } from './claude-profile-cleanup-tx'
import { parseStrictProfileJson } from './claude-profile-legacy-filter'
import { provisionClaudeAccountProfile } from './claude-profile-setup'

const cleanups: (() => void)[] = []
afterEach(() =>
  cleanups
    .splice(0)
    .toReversed()
    .forEach((fn) => fn())
)
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const [ex, rd, wr, ren] = [
  fs.existsSync,
  (p: string) => fs.readFileSync(p, 'utf8'),
  fs.writeFileSync,
  fs.renameSync
]
const mkd = (p: string) => fs.mkdirSync(p, { recursive: true })
const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true })
const wrJ = (p: string, v: unknown) => wr(p, JSON.stringify(v))
const rdJ = (p: string) => parseStrictProfileJson(fs.readFileSync(p))
const makeRoot = (prefix: string, local = false) => {
  const base = local && process.platform === 'linux' ? process.cwd() : tmpdir()
  const d = fs.realpathSync.native(fs.mkdtempSync(join(base, prefix)))
  return (cleanups.push(() => rm(d)), d)
}

class FakeChild extends ChildProcess {
  override readonly stdin = new PassThrough()
  override readonly stdout = new PassThrough()
  override readonly stderr = new PassThrough()
  override readonly stdio: [PassThrough, PassThrough, PassThrough, null, null]
  constructor(private readonly onKill: () => void) {
    super()
    this.stdio = [this.stdin, this.stdout, this.stderr, null, null]
  }
  override kill(): boolean {
    return (this.onKill(), true)
  }
}

function makeFakeSpawner() {
  const held = new Set<string>()
  let spawns = 0
  const spawn: PipedProcessSpawner = (spec) => {
    spawns += 1
    const [, lockPath = '', ...paths] = spec.args ?? []
    let closed = false
    const finish = (code: number | null) => {
      if (!closed) {
        closed = true
        held.delete(lockPath)
        queueMicrotask(() => child.emit('close', code))
      }
    }
    const child = new FakeChild(() => finish(null))
    if (held.has(lockPath)) {
      return (queueMicrotask(() => finish(6)), child)
    }
    held.add(lockPath)
    queueMicrotask(() => child.stdout.write('ready exclusive-move-v1\n'))
    let buf = ''
    child.stdin.on('end', () => finish(0))
    child.stdin.on('data', (c: Buffer) => {
      buf += c.toString('utf8')
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        const m = /^move (\d+) (\d+)$/.exec(buf.slice(0, nl).trim())
        buf = buf.slice(nl + 1)
        const [f, t] = m ? [paths[Number(m[1])], paths[Number(m[2])]] : ['', '']
        const reply = !m
          ? 'err other EINVAL\n'
          : ex(t)
            ? 'err occupied EEXIST\n'
            : !ex(f)
              ? 'err other ENOENT\n'
              : (ren(f, t), 'ok\n')
        child.stdout.write(reply)
      }
    })
    return child
  }
  return { spawn, count: () => spawns }
}

function makeFx(local = false) {
  const root = makeRoot('orca-cleanup-2a2-', local)
  const [dataRoot, userHome] = [join(root, 'data'), join(root, 'user')]
  const defaultHome = join(userHome, '.claude')
  const target = { runtime: 'host', executionHostId: 'local' } as const
  const profile = describeClaudeProfile(dataRoot, 'acct-1', target)
  void (mkd(defaultHome), mkd(profile.home))
  const marker = claudeProfileMarkerPath(profile)
  wrJ(marker, { version: 1, accountId: 'acct-1', runtime: 'host' })
  const [parent, home] = [dirname(profile.home), profile.home]
  const txDir = join(parent, '.cleanup-tx')
  return {
    root,
    dataRoot,
    userHome,
    defaultHome,
    profile,
    marker,
    txDir,
    pSet: join(defaultHome, 'settings.json'),
    mSet: join(home, 'settings.json'),
    pLoc: join(defaultHome, 'settings.local.json'),
    mLoc: join(home, 'settings.local.json'),
    sSet: join(parent, 'settings-sync.json'),
    sLoc: join(parent, 'settings.local-sync.json')
  }
}

type Fx = ReturnType<typeof makeFx>
const HOOK_OK = {
  agent: 'claude' as const,
  state: 'installed' as const,
  configPath: '',
  managedHooksPresent: true,
  detail: null
}
const run = (fx: Fx, extra?: { cleanup?: CleanupOptions; resume?: boolean; hooks?: () => void }) =>
  provisionClaudeAccountProfile({
    dataRoot: fx.dataRoot,
    profile: fx.profile,
    userHome: fx.userHome,
    installHooks: extra?.hooks ? () => (extra.hooks!(), HOOK_OK) : null,
    resumeHooksOnly: extra?.resume,
    cleanup: extra?.cleanup
  })
const onceStep =
  (step: string, fn: () => void, hit = false) =>
  (s: string) => {
    if (s === step && !hit) {
      hit = true
      fn()
    }
  }
const boom = (msg: string): never => {
  throw new Error(msg)
}

const ALL_SUBPHASES = [
  'after-arm',
  'after-hold',
  'after-install',
  'after-commit',
  'after-sync-arm',
  'after-sync-hold',
  'after-sync-install',
  'after-sync-commit',
  'after-delete-hold',
  'beforeMarker'
] as const

describe('PR 2A-2 legacy settings cleanup transaction engine', () => {
  it.each(ALL_SUBPHASES)('recovers cleanly after crash at %s', async (at) => {
    const [fx, fake] = [makeFx(), makeFakeSpawner()]
    const [pJ, pL] = [
      { theme: 'dark', apiKeyHelper: '/bin/k' },
      { env: { ANTHROPIC_API_KEY: 'sk' } }
    ]
    void (wrJ(fx.pSet, pJ), wrJ(fx.mSet, pJ), wrJ(fx.sSet, { theme: sha('old') }))
    void (wrJ(fx.pLoc, pL), wrJ(fx.mLoc, pL))
    let hit = false
    const crashOpts: CleanupOptions = {
      program: process.execPath,
      spawn: fake.spawn,
      onStep: onceStep(at, () => ((hit = true), boom(`boom:${at}`))),
      beforeMarker: () => void (at === 'beforeMarker' && !hit && ((hit = true), boom('boom:bm')))
    }
    await (at === 'beforeMarker'
      ? expect(run(fx, { cleanup: crashOpts })).rejects.toThrow('boom:bm')
      : run(fx, { cleanup: crashOpts }))
    eq([hit, rdJ(fx.marker).cleanupVersion], [true, undefined])
    const r = await run(fx, { cleanup: { program: process.execPath, spawn: fake.spawn } })
    eq([r.outcome, r.warnings, rdJ(fx.marker).cleanupVersion], ['prepared', [], 1])
    eq(
      [rdJ(fx.mSet), ex(fx.mLoc), ex(join(fx.txDir, 'tx.json')), ex(join(fx.txDir, 'tx.lock'))],
      [{ theme: 'dark' }, false, false, true]
    )
  })

  it('preserves changed targets, freezes sync revisions, and skips absent personal local/dir', async () => {
    const c = { program: process.execPath, spawn: makeFakeSpawner().spawn }
    // Review #1: malformed personal + no sync -> fix personal + edit account -> preserved across retries.
    const fx1 = makeFx()
    void (wr(fx1.pSet, '{bad'), wrJ(fx1.mSet, { theme: 'light' }))
    eq((await run(fx1, { cleanup: c })).surfaces['settings.json'], 'failed')
    void (wrJ(fx1.pSet, { theme: 'dark' }), wrJ(fx1.mSet, { theme: 'light', custom: 1 }))
    const r1 = await run(fx1, { cleanup: c })
    eq([r1.warnings, rdJ(fx1.marker).cleanupVersion], [[], 1])
    await run(fx1, { cleanup: c })
    eq(rdJ(fx1.mSet), { theme: 'light', custom: 1 })

    // Audit #2: edit target at after-arm with no sync -> preserved across Run 1, Run 2, and Run 3.
    const [fx2, orig] = [makeFx(), { model: 'a', apiKeyHelper: 'old' }]
    void (wrJ(fx2.pSet, orig), wrJ(fx2.mSet, orig))
    const editArm = onceStep('after-arm', () => wrJ(fx2.mSet, { model: 'b', apiKeyHelper: 'own' }))
    await run(fx2, { cleanup: { ...c, onStep: editArm } })
    eq((await run(fx2, { cleanup: c })).warnings, [])
    await run(fx2, { cleanup: c })
    eq(rdJ(fx2.mSet), { model: 'b', apiKeyHelper: 'own' })

    // Review #1: sync ledger created after freeze cannot authorize destructive merge.
    const fxS = makeFx()
    void (wr(fxS.pSet, '{bad'), wrJ(fxS.mSet, { theme: 'light' }))
    await run(fxS, { cleanup: c })
    void (wrJ(fxS.pSet, { theme: 'dark' }), wrJ(fxS.sSet, { theme: sha('light') }))
    const rS = await run(fxS, { cleanup: c })
    eq(
      [rS.warnings.some((w) => w.code === 'retained-conflict'), rdJ(fxS.mSet)],
      [true, { theme: 'light' }]
    )

    // Review #2 + Spec #5: missing personal settings.local.json and missing personal ~/.claude dir.
    const [fx3, hooks] = [makeFx(), vi.fn()]
    void (wrJ(fx3.mLoc, { theme: 'light', model: 'mine' }), wrJ(fx3.sLoc, { theme: sha('light') }))
    rm(fx3.defaultHome)
    const r3 = await run(fx3, { cleanup: c, hooks })
    eq([r3.warnings, rdJ(fx3.marker).cleanupVersion, hooks.mock.calls.length], [[], 1, 1])
    eq(rdJ(fx3.mLoc), { theme: 'light', model: 'mine' })
  })

  it('halts on recovery failure, checkpoints sync before retire, and fails closed on delete/reval', async () => {
    const c = { program: process.execPath, spawn: makeFakeSpawner().spawn }
    const src = { theme: 'dark', apiKeyHelper: '/bin/k' }
    // Review #3 + Audit #6: failed recovery on oversized settings-sync.json halts without stamping v1.
    const fx1 = makeFx()
    void (wrJ(fx1.pSet, src), wrJ(fx1.mSet, src))
    await run(fx1, { cleanup: { ...c, onStep: onceStep('after-install', () => boom('x')) } })
    wr(fx1.sSet, Buffer.alloc(4 * 1024 * 1024 + 1, 0x20))
    const r1 = await run(fx1, { cleanup: c })
    eq(
      [
        r1.surfaces['settings.json'],
        rdJ(fx1.marker).cleanupVersion,
        ex(join(fx1.txDir, 'tx.json'))
      ],
      ['failed', undefined, true]
    )
    rm(fx1.sSet)
    eq([(await run(fx1, { cleanup: c })).warnings, rdJ(fx1.marker).cleanupVersion], [[], 1])

    // Review #3: crash after sync-hold retired (post-sync-commit) settles cleanly without conflict.
    const fx2 = makeFx()
    void (wrJ(fx2.pSet, src), wrJ(fx2.mSet, src), wrJ(fx2.sSet, { theme: sha('old') }))
    const dropSyncHold = onceStep(
      'after-sync-commit',
      () => (rm(join(fx2.txDir, 's0-sync-hold')), boom('s'))
    )
    await run(fx2, { cleanup: { ...c, onStep: dropSyncHold } })
    eq([(await run(fx2, { cleanup: c })).warnings, rdJ(fx2.marker).cleanupVersion], [[], 1])

    // Review #4: unvalidated delete-hold rolls back on personal change AND target edit between arm & hold.
    for (const mode of ['personal', 'target'] as const) {
      const [fx3, priv] = [makeFx(), { apiKeyHelper: '/bin/personal' }]
      void (wrJ(fx3.pLoc, priv), wrJ(fx3.mLoc, priv))
      const step = mode === 'personal' ? 'after-delete-hold' : 'after-arm'
      const act =
        mode === 'personal'
          ? () => (wrJ(fx3.pLoc, { apiKeyHelper: '/bin/new' }), boom('del'))
          : () => wrJ(fx3.mLoc, { apiKeyHelper: '/bin/own' })
      await run(fx3, { cleanup: { ...c, onStep: onceStep(step, act) } })
      const r3 = await run(fx3, { cleanup: c })
      const want = mode === 'personal' ? '/bin/personal' : '/bin/own'
      eq(
        [r3.warnings, rdJ(fx3.marker).cleanupVersion, rdJ(fx3.mLoc)],
        [[], 1, { apiKeyHelper: want }]
      )
    }

    // Audit #9: absent target still revalidates personal source at after-arm (no stale install).
    const fx4 = makeFx()
    wrJ(fx4.pSet, { model: 'a' })
    const chgP = onceStep('after-arm', () => wrJ(fx4.pSet, { model: 'new' }))
    const r4 = await run(fx4, { cleanup: { ...c, onStep: chgP } })
    eq([r4.surfaces['settings.json'], ex(fx4.mSet)], ['failed', false])
    eq([(await run(fx4, { cleanup: c })).warnings, rdJ(fx4.mSet)], [[], { model: 'new' }])
  })

  it('guards home swap, swapped tx retire, v2 marker, pre-arm stages, conflicts, and controls', async () => {
    const [fake, src] = [makeFakeSpawner(), { theme: 'dark', apiKeyHelper: '/bin/k' }]
    const c = { program: process.execPath, spawn: fake.spawn }

    // Audit #5: replacing home mid-tx at after-hold aborts without writing into new empty home.
    const fx1 = makeFx()
    void (wrJ(fx1.pSet, src), wrJ(fx1.mSet, { custom: 'old', apiKeyHelper: '/bin/k' }))
    const swapH = onceStep(
      'after-hold',
      () => (ren(fx1.profile.home, join(fx1.root, 'p')), mkd(fx1.profile.home))
    )
    const r1 = await run(fx1, { cleanup: { ...c, onStep: swapH } })
    eq([r1.warnings.some((w) => w.code === 'retained-conflict'), ex(fx1.mSet)], [true, false])

    // Audit #4 & #8: swapped .cleanup-tx preserves foreign sentinels; concurrent v2 never downgrades.
    const [fx2, foreign] = [makeFx(), join(makeRoot('orca-foreign-'), 'foreign')]
    void (mkd(foreign), wr(join(foreign, 'tx.json'), 's-tx'), wr(join(foreign, 'tx.lock'), 's-lk'))
    const swapTx = () => (
      ren(fx2.txDir, join(fx2.root, 'ptx')),
      fs.symlinkSync(foreign, fx2.txDir, 'junction')
    )
    const r2 = await run(fx2, { cleanup: { ...c, beforeMarker: swapTx } })
    eq(
      [
        r2.warnings.some((w) => w.code === 'retained-conflict'),
        rd(join(foreign, 'tx.json')),
        rd(join(foreign, 'tx.lock'))
      ],
      [true, 's-tx', 's-lk']
    )

    const fx3 = makeFx()
    const wrV2 = () =>
      wrJ(fx3.marker, { version: 1, accountId: 'acct-1', runtime: 'host', cleanupVersion: 2 })
    const r3 = await run(fx3, { cleanup: { ...c, beforeMarker: wrV2 } })
    eq(
      [r3.warnings, rdJ(fx3.marker).cleanupVersion, ex(join(fx3.txDir, 'tx.json'))],
      [[], 2, false]
    )

    // Review #7 + Audit #6/#7: pre-arm s0-stage & s0-sync-stage recover without EEXIST; stale quarantined.
    const fx4 = makeFx()
    void (wrJ(fx4.pSet, src), wrJ(fx4.mSet, src), mkd(fx4.txDir))
    void (
      wr(join(fx4.txDir, 's0-stage'), '{"stale":1}\n'),
      wr(join(fx4.txDir, 's0-sync-stage'), '{"s":1}\n')
    )
    const r4 = await run(fx4, { cleanup: c })
    eq([r4.warnings, rdJ(fx4.marker).cleanupVersion], [[], 1])
    eq(fs.readdirSync(fx4.txDir).filter((n) => n.includes('.quarantine-')).length, 2)

    // Post-install modified hold preserves evidence as conflict.
    const fxC = makeFx()
    void (wrJ(fxC.pSet, src), wrJ(fxC.mSet, src))
    const modH = onceStep('after-install', () => wr(join(fxC.txDir, 's0-hold'), '{"late":true}\n'))
    const rC = await run(fxC, { cleanup: { ...c, onStep: modH } })
    eq(
      [rC.warnings.some((w) => w.code === 'retained-conflict'), rd(join(fxC.txDir, 's0-hold'))],
      [true, '{"late":true}\n']
    )

    // Controls: pending resume-only and completed launch spawn ZERO helpers.
    const [fx5, hooks5, before] = [makeFx(), vi.fn(), fake.count()]
    const resP = await run(fx5, { cleanup: c, resume: true, hooks: hooks5 })
    eq(
      [resP.outcome, resP.warnings[0]?.code, hooks5.mock.calls.length, fake.count()],
      ['refused', 'locked', 0, before]
    )
    wrJ(fx5.marker, { version: 1, accountId: 'acct-1', runtime: 'host', cleanupVersion: 1 })
    const resD = await run(fx5, { cleanup: c, hooks: hooks5 })
    eq([resD.outcome, hooks5.mock.calls.length, fake.count()], ['prepared', 1, before])
  })

  it.runIf(process.env.ORCA_JOURNAL_NATIVE_LOCK_TEST === '1' && process.platform === 'linux')(
    'verifies real Linux Btrfs native journal-file-lock across crash, EACCES, delete, home-swap & pre-arm',
    async () => {
      const c: CleanupOptions = { program: await nativeFileLockBinaryPath() }
      const [src, priv] = [
        { theme: 'dark', apiKeyHelper: '/bin/k' },
        { env: { ANTHROPIC_API_KEY: 'sk' } }
      ]

      // 1. Native crash at after-install + EACCES on settings-sync.json halting recovery + convergence.
      const fx1 = makeFx(true)
      void (wrJ(fx1.pSet, src), wrJ(fx1.mSet, src), wrJ(fx1.sSet, { theme: sha('old') }))
      void (wrJ(fx1.pLoc, priv), wrJ(fx1.mLoc, priv))
      await run(fx1, { cleanup: { ...c, onStep: onceStep('after-install', () => boom('n')) } })
      fs.chmodSync(fx1.sSet, 0o000)
      try {
        eq(
          [
            (await run(fx1, { cleanup: c })).surfaces['settings.json'],
            rdJ(fx1.marker).cleanupVersion
          ],
          ['failed', undefined]
        )
      } finally {
        fs.chmodSync(fx1.sSet, 0o600)
      }
      const ok1 = await run(fx1, { cleanup: c })
      eq([ok1.outcome, ok1.warnings, rdJ(fx1.marker).cleanupVersion], ['prepared', [], 1])
      eq(
        [
          rdJ(fx1.mSet),
          ex(fx1.mLoc),
          ex(join(fx1.txDir, 'tx.json')),
          ex(join(fx1.txDir, 'tx.lock'))
        ],
        [{ theme: 'dark' }, false, false, true]
      )

      // 2. Native Audit #7 transient freeze EACCES + Audit #9 EACCES at after-hold rollback + recovery.
      const fx2 = makeFx(true)
      void (wrJ(fx2.pSet, src), wrJ(fx2.mSet, src), fs.chmodSync(fx2.mSet, 0o000))
      try {
        eq(
          [
            (await run(fx2, { cleanup: c })).surfaces['settings.json'],
            ex(join(fx2.txDir, 'tx.json'))
          ],
          ['failed', false]
        )
      } finally {
        fs.chmodSync(fx2.mSet, 0o600)
      }
      try {
        const deny = onceStep('after-hold', () => fs.chmodSync(fx2.pSet, 0o000))
        const rH = await run(fx2, { cleanup: { ...c, onStep: deny } })
        eq([rH.surfaces['settings.json'], ex(fx2.mSet), rdJ(fx2.mSet)], ['failed', true, src])
      } finally {
        fs.chmodSync(fx2.pSet, 0o600)
      }
      eq(
        [(await run(fx2, { cleanup: c })).warnings, rdJ(fx2.mSet), rdJ(fx2.marker).cleanupVersion],
        [[], { theme: 'dark' }, 1]
      )

      // 3. Native pre-arm exact s0-stage recovery + home-swap abort.
      const fx3 = makeFx(true)
      void (wrJ(fx3.pSet, src), wrJ(fx3.mSet, src), mkd(fx3.txDir))
      wr(join(fx3.txDir, 's0-stage'), `${JSON.stringify({ theme: 'dark' }, null, 2)}\n`)
      eq(
        [
          (await run(fx3, { cleanup: c })).warnings,
          rdJ(fx3.marker).cleanupVersion,
          ex(join(fx3.txDir, 's0-stage'))
        ],
        [[], 1, false]
      )

      const fx4 = makeFx(true)
      void (wrJ(fx4.pSet, src), wrJ(fx4.mSet, src))
      const swapN = onceStep(
        'after-hold',
        () => (ren(fx4.profile.home, join(fx4.root, 'p')), mkd(fx4.profile.home))
      )
      const r4 = await run(fx4, { cleanup: { ...c, onStep: swapN } })
      eq([r4.warnings.some((w) => w.code === 'retained-conflict'), ex(fx4.mSet)], [true, false])
    }
  )
})
