import { ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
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
const runCleanups = () =>
  void cleanups
    .splice(0)
    .toReversed()
    .forEach((fn) => fn())
afterEach(runCleanups)
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const ex = fs.existsSync
const rd = (p: string) => fs.readFileSync(p, 'utf8')
const [wr, ren] = [fs.writeFileSync, fs.renameSync]
const mkd = (p: string) => fs.mkdirSync(p, { recursive: true })
const rm = (p: string) => fs.rmSync(p, { recursive: true, force: true })
const wrJ = (p: string, v: unknown) => wr(p, JSON.stringify(v))
const rdJ = (p: string) => parseStrictProfileJson(fs.readFileSync(p))
const makeRoot = (p: string, local = false) => {
  const base = local && process.platform === 'linux' ? process.cwd() : tmpdir()
  const d = fs.realpathSync.native(fs.mkdtempSync(join(base, p)))
  return (cleanups.push(() => rm(d)), d)
}
const deny = async <T>(p: string, fn: () => Promise<T>) => {
  fs.chmodSync(p, 0o000)
  try {
    return await fn()
  } finally {
    fs.chmodSync(p, 0o600)
  }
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
    const fin = (code: number | null) => {
      if (closed) {
        return
      }
      void ((closed = true), held.delete(lockPath), queueMicrotask(() => child.emit('close', code)))
    }
    const child = new FakeChild(() => fin(null))
    if (held.has(lockPath)) {
      return (queueMicrotask(() => fin(6)), child)
    }
    held.add(lockPath)
    queueMicrotask(() => child.stdout.write('ready exclusive-move-v1\n'))
    let buf = ''
    child.stdin.on('end', () => fin(0))
    child.stdin.on('data', (c: Buffer) => {
      buf += c.toString('utf8')
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        const m = /^move (\d+) (\d+)$/.exec(buf.slice(0, nl).trim())
        buf = buf.slice(nl + 1)
        const [f, t] = m ? [paths[Number(m[1])], paths[Number(m[2])]] : ['', '']
        const err = !m ? 'other EINVAL' : ex(t) ? 'occupied EEXIST' : !ex(f) ? 'other ENOENT' : ''
        child.stdout.write(err ? `err ${err}\n` : (ren(f, t), 'ok\n'))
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
  const tgt = { runtime: 'host', executionHostId: 'local' } as const
  const profile = describeClaudeProfile(dataRoot, 'acct-1', tgt)
  void (mkd(defaultHome), mkd(profile.home))
  const marker = claudeProfileMarkerPath(profile)
  wrJ(marker, { version: 1, accountId: 'acct-1', runtime: 'host' })
  const [parent, home, d] = [dirname(profile.home), profile.home, defaultHome]
  const [txDir, s, l] = [join(parent, '.cleanup-tx'), 'settings.json', 'settings.local.json']
  const [pSet, mSet, pLoc, mLoc] = [join(d, s), join(home, s), join(d, l), join(home, l)]
  const [sSet, sLoc] = [
    join(parent, 'settings-sync.json'),
    join(parent, 'settings.local-sync.json')
  ]
  const a = { root, dataRoot, userHome, defaultHome, profile, marker, txDir }
  return { ...a, pSet, mSet, pLoc, mLoc, sSet, sLoc }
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
const seed = (fx: Fx, p: unknown, m: unknown, s?: unknown) =>
  void (wrJ(fx.pSet, p), wrJ(fx.mSet, m), s !== undefined && wrJ(fx.sSet, s))
const seedL = (fx: Fx, p: unknown, m: unknown, s?: unknown) =>
  void (wrJ(fx.pLoc, p), wrJ(fx.mLoc, m), s !== undefined && wrJ(fx.sLoc, s))
const ver = (fx: Fx) => rdJ(fx.marker).cleanupVersion
const txF = (fx: Fx, n: string) => join(fx.txDir, n)
const hasC = (r: Awaited<ReturnType<typeof run>>, c: string) => r.warnings.some((w) => w.code === c)
const onceStep =
  (step: string, fn: () => void, hit = false) =>
  (s: string) =>
    void (s === step && !hit && ((hit = true), fn()))
const boom = (msg: string): never => {
  throw new Error(msg)
}
const failUnlinkOnce = async (target: string, fn: () => Promise<unknown>) => {
  const realUnl = fsp.unlink
  let hit = false
  const spy = (p: fs.PathLike) =>
    !hit && String(p) === target ? ((hit = true), boom('ret')) : realUnl(p)
  using _u = vi.spyOn(fsp, 'unlink').mockImplementation(spy)
  await fn()
}
const calls = (f: { mock: { calls: unknown[] } }) => f.mock.calls.length
const ALL_SUBPHASES =
  'after-arm after-hold after-install after-commit after-sync-arm after-sync-hold after-sync-install after-sync-commit after-delete-hold beforeMarker'.split(
    ' '
  )

describe('PR 2A-2 legacy settings cleanup transaction engine', () => {
  it.each(ALL_SUBPHASES)('recovers cleanly after crash at %s', async (at) => {
    const [fx, fake] = [makeFx(), makeFakeSpawner()]
    const pJ = { theme: 'dark', apiKeyHelper: '/bin/k' }
    const pL = { env: { ANTHROPIC_API_KEY: 'sk' } }
    void (seed(fx, pJ, pJ, { theme: sha('old') }), seedL(fx, pL, pL))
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
    eq([hit, ver(fx)], [true, undefined])
    const r = await run(fx, { cleanup: { program: process.execPath, spawn: fake.spawn } })
    eq([r.outcome, r.warnings, ver(fx), rdJ(fx.mSet)], ['prepared', [], 1, { theme: 'dark' }])
    eq([ex(fx.mLoc), ex(txF(fx, 'tx.json')), ex(txF(fx, 'tx.lock'))], [false, false, true])
  })

  it('preserves changed targets, frozen sync ledgers, empty-{} edits, and absent local/dir', async () => {
    const c = { program: process.execPath, spawn: makeFakeSpawner().spawn }
    const orig = { apiKeyHelper: 'old', model: 'a' }
    const ownB = { apiKeyHelper: 'own', model: 'b' }
    const fx1 = makeFx()
    void (wr(fx1.pSet, '{bad'), wrJ(fx1.mSet, { theme: 'light' }))
    eq((await run(fx1, { cleanup: c })).surfaces['settings.json'], 'failed')
    seed(fx1, { theme: 'dark' }, { theme: 'light', custom: 1 })
    eq([(await run(fx1, { cleanup: c })).warnings, ver(fx1)], [[], 1])
    await run(fx1, { cleanup: c })
    eq(rdJ(fx1.mSet), { theme: 'light', custom: 1 })
    const [fxR1, edited] = [makeFx(), { custom: 1, theme: 'light', apiKeyHelper: 'own' }]
    void (wr(fxR1.pSet, '{bad'), wrJ(fxR1.mSet, { theme: 'dark', apiKeyHelper: 'p' }))
    wrJ(fxR1.sSet, { theme: sha('old') })
    await run(fxR1, { cleanup: c })
    void (rm(fxR1.sSet), seed(fxR1, { theme: 'dark' }, edited))
    eq([hasC(await run(fxR1, { cleanup: c }), 'retained-conflict'), ver(fxR1)], [true, undefined])
    await run(fxR1, { cleanup: c })
    eq(rdJ(fxR1.mSet), edited)
    for (const isLoc of [false, true]) {
      for (const mode of ['chmod', 'arm', 'no-ledger'] as const) {
        const fx = makeFx()
        const [pF, mF, sF] = isLoc ? [fx.pLoc, fx.mLoc, fx.sLoc] : [fx.pSet, fx.mSet, fx.sSet]
        void (wrJ(pF, orig), wrJ(mF, orig), mode !== 'no-ledger' && wrJ(sF, {}))
        if (mode === 'chmod') {
          wr(join(fx.defaultHome, 'CLAUDE.md'), 'm\n')
          await deny(mF, () => run(fx, { cleanup: c }))
          eq(ex(join(fx.profile.home, 'CLAUDE.md')), true)
          wrJ(mF, ownB)
        } else {
          await run(fx, { cleanup: { ...c, onStep: onceStep('after-arm', () => wrJ(mF, ownB)) } })
        }
        eq([(await run(fx, { cleanup: c })).warnings, ver(fx), rdJ(mF)], [[], 1, ownB])
        await (await run(fx, { cleanup: c }), run(fx, { cleanup: c }))
        eq(rdJ(mF), ownB)
      }
    }
    const fxS = makeFx()
    void (wr(fxS.pSet, '{bad'), wrJ(fxS.mSet, { theme: 'light' }))
    await run(fxS, { cleanup: c })
    void (wrJ(fxS.pSet, { theme: 'dark' }), wrJ(fxS.sSet, { theme: sha('light') }))
    eq(
      [hasC(await run(fxS, { cleanup: c }), 'retained-conflict'), rdJ(fxS.mSet)],
      [true, { theme: 'light' }]
    )
    const [fx3, hooks] = [makeFx(), vi.fn()]
    void (wrJ(fx3.mLoc, { theme: 'light', model: 'mine' }), wrJ(fx3.sLoc, { theme: sha('light') }))
    rm(fx3.defaultHome)
    const r3 = await run(fx3, { cleanup: c, hooks })
    eq(
      [r3.warnings, ver(fx3), calls(hooks), rdJ(fx3.mLoc)],
      [[], 1, 1, { theme: 'light', model: 'mine' }]
    )
  })

  it('guards missing stage, recovery faults, delete/reval, home loss, crash stages, and controls', async () => {
    const [fake, src] = [makeFakeSpawner(), { theme: 'dark', apiKeyHelper: '/bin/k' }]
    const [c, orig] = [
      { program: process.execPath, spawn: fake.spawn },
      { apiKeyHelper: 'old', model: 'a' }
    ]
    for (const [isLoc, stg] of [
      [false, 's0-stage'],
      [true, 's1-stage']
    ] as const) {
      const fx = makeFx()
      void (isLoc
        ? seedL(fx, { model: 'new' }, { model: 'old', only: 'unique' }, { model: sha('old') })
        : seed(fx, orig, { ...orig, only: 'unique' }, {}))
      await run(fx, { cleanup: { ...c, onStep: onceStep('after-hold', () => boom('h')) } })
      rm(txF(fx, stg))
      const want = isLoc ? { model: 'new', only: 'unique' } : { model: 'a', only: 'unique' }
      const r = await run(fx, { cleanup: c })
      eq([r.warnings, ver(fx), rdJ(isLoc ? fx.mLoc : fx.mSet)], [[], 1, want])
    }
    const fSpecs =
      'after-install:b after-sync-install:c after-sync-install:b after-sync-commit:c after-sync-commit:b'.split(
        ' '
      )
    for (const spec of fSpecs) {
      const [[at, f], fx, hk] = [spec.split(':'), makeFx(), vi.fn()]
      seed(fx, orig, orig, at === 'after-install' ? undefined : {})
      await run(fx, { cleanup: { ...c, onStep: onceStep(at, () => boom('sy')) } })
      const savedY = ex(fx.sSet) ? rd(fx.sSet) : null
      const chk = async () => {
        const r = await run(fx, { cleanup: c, hooks: hk })
        eq(
          [r.surfaces['settings.json'], calls(hk), ver(fx), ex(txF(fx, 'tx.json'))],
          ['failed', 0, undefined, true]
        )
      }
      if (f === 'c') {
        await deny(fx.sSet, chk)
      } else {
        wr(fx.sSet, Buffer.alloc(4 * 1024 * 1024 + 1, 0x20))
        await chk()
        void (savedY === null ? rm(fx.sSet) : wr(fx.sSet, savedY))
      }
      eq([(await run(fx, { cleanup: c, hooks: hk })).warnings, ver(fx), calls(hk)], [[], 1, 1])
    }
    const fx2 = makeFx()
    seed(fx2, src, src, { theme: sha('old') })
    await run(fx2, {
      cleanup: {
        ...c,
        onStep: onceStep('after-sync-commit', () => (rm(txF(fx2, 's0-sync-hold')), boom('s')))
      }
    })
    eq([(await run(fx2, { cleanup: c })).warnings, ver(fx2)], [[], 1])
    for (const mode of ['personal', 'target'] as const) {
      const [fx3, priv] = [makeFx(), { apiKeyHelper: '/bin/personal' }]
      seedL(fx3, priv, priv)
      const [step, act] =
        mode === 'personal'
          ? ['after-delete-hold', () => (wrJ(fx3.pLoc, { apiKeyHelper: '/bin/new' }), boom('d'))]
          : ['after-arm', () => wrJ(fx3.mLoc, { apiKeyHelper: '/bin/own' })]
      await run(fx3, { cleanup: { ...c, onStep: onceStep(step, act) } })
      const want = { apiKeyHelper: mode === 'personal' ? '/bin/personal' : '/bin/own' }
      eq([(await run(fx3, { cleanup: c })).warnings, ver(fx3), rdJ(fx3.mLoc)], [[], 1, want])
    }
    const fx4 = makeFx()
    wrJ(fx4.pSet, { model: 'a' })
    const r4a = await run(fx4, {
      cleanup: { ...c, onStep: onceStep('after-arm', () => wrJ(fx4.pSet, { model: 'new' })) }
    })
    eq([r4a.surfaces['settings.json'], ex(fx4.mSet)], ['failed', false])
    eq([(await run(fx4, { cleanup: c })).warnings, rdJ(fx4.mSet)], [[], { model: 'new' }])
    for (const spec of ['dir:after-hold', 'sym:after-hold', 'dir:beforeMarker']) {
      const [[kind, at], fx, hk] = [spec.split(':'), makeFx(), vi.fn()]
      const repl = join(makeRoot('orca-repl-'), 't')
      void (mkd(repl), wr(join(fx.defaultHome, 'CLAUDE.md'), 'm\n'), seed(fx, orig, orig))
      wr(join(fx.defaultHome, 'history.jsonl'), '{}\n')
      const swap = () => (
        ren(fx.profile.home, join(fx.root, 'p')),
        void (kind === 'sym'
          ? fs.symlinkSync(repl, fx.profile.home, 'junction')
          : mkd(fx.profile.home))
      )
      const swC =
        at === 'beforeMarker' ? { ...c, beforeMarker: swap } : { ...c, onStep: onceStep(at, swap) }
      await run(fx, { cleanup: swC, hooks: hk })
      const chk = kind === 'sym' ? repl : fx.profile.home
      eq([fs.readdirSync(chk), calls(hk)], [[], at === 'beforeMarker' ? 1 : 0])
      hk.mockClear()
      await deny(txF(fx, 'tx.json'), async () => {
        for (let i = 0; i < 2; i++) {
          const r = await run(fx, { cleanup: c, hooks: hk })
          eq([hasC(r, 'unreadable'), fs.readdirSync(chk), calls(hk)], [kind === 'dir', [], 0])
          eq([ver(fx), ex(txF(fx, 'tx.json'))], [undefined, true])
        }
      })
      await run(fx, { cleanup: c, hooks: hk })
      eq([fs.readdirSync(chk), calls(hk), ver(fx)], [[], 0, undefined])
    }
    const [fxTx, foreign] = [makeFx(), join(makeRoot('orca-foreign-'), 'foreign')]
    void (mkd(foreign), wr(join(foreign, 'tx.json'), 's-tx'), wr(join(foreign, 'tx.lock'), 's-lk'))
    const swTx = () => (
      ren(fxTx.txDir, join(fxTx.root, 'ptx')),
      fs.symlinkSync(foreign, fxTx.txDir, 'junction')
    )
    const rTx = await run(fxTx, { cleanup: { ...c, beforeMarker: swTx } })
    eq([hasC(rTx, 'retained-conflict'), rd(join(foreign, 'tx.json'))], [true, 's-tx'])
    eq(rd(join(foreign, 'tx.lock')), 's-lk')
    const fxV2 = makeFx()
    const wrV2 = () =>
      wrJ(fxV2.marker, { version: 1, accountId: 'acct-1', runtime: 'host', cleanupVersion: 2 })
    const rV2 = await run(fxV2, { cleanup: { ...c, beforeMarker: wrV2 } })
    eq([rV2.warnings, ver(fxV2), ex(txF(fxV2, 'tx.json'))], [[], 2, false])
    const fxQ = makeFx()
    void (seed(fxQ, src, src), mkd(fxQ.txDir), wr(txF(fxQ, 's0-stage'), '{"s":1}\n'))
    wr(txF(fxQ, 's0-sync-stage'), '{"y":1}\n')
    const rQ = await run(fxQ, { cleanup: c })
    eq(
      [rQ.warnings, fs.readdirSync(fxQ.txDir).filter((n) => n.includes('.quarantine-')).length],
      [[], 2]
    )
    const fxC = makeFx()
    seed(fxC, src, src)
    const modH = onceStep('after-install', () => wr(txF(fxC, 's0-hold'), '{"late":true}\n'))
    const rC = await run(fxC, { cleanup: { ...c, onStep: modH } })
    eq([hasC(rC, 'retained-conflict'), rd(txF(fxC, 's0-hold'))], [true, '{"late":true}\n'])
    for (const hitAt of [1, 3] as const) {
      const fx = makeFx()
      seed(fx, orig, orig)
      let [n, saved] = [0, Buffer.alloc(0)]
      const realRen = fsp.rename
      const spy = (a: fs.PathLike, b: fs.PathLike) =>
        ++n === hitAt ? ((saved = fs.readFileSync(String(a))), boom('tx')) : realRen(a, b)
      using sR = vi.spyOn(fsp, 'rename').mockImplementation(spy)
      await run(fx, { cleanup: c })
      sR.mockRestore()
      const txStg = txF(fx, 'tx.json.stage')
      wr(txStg, saved)
      eq([(await run(fx, { cleanup: c })).warnings, ver(fx), ex(txStg)], [[], 1, false])
    }
    const [fxP, fxR] = [makeFx(), makeFx()]
    void (seed(fxP, orig, orig), seed(fxR, orig, orig))
    const [mStage, mLock] = [`${fxP.marker}.stage`, `${fxP.marker}.lock`]
    const mBody = `${JSON.stringify({ version: 1, accountId: 'acct-1', runtime: 'host', cleanupVersion: 1 })}\n`
    const crashMk = () => (wr(mStage, mBody), mkd(mLock), fs.utimesSync(mLock, 0, 0), boom('ms'))
    await run(fxP, { cleanup: { ...c, beforeMarker: crashMk } }).catch(() => {})
    eq([(await run(fxP, { cleanup: c })).warnings, ver(fxP), ex(mStage)], [[], 1, false])
    const retItem = join(dirname(fxR.profile.home), '.cleanup-retire', 'item')
    await failUnlinkOnce(retItem, () => run(fxR, { cleanup: c }))
    eq(ex(retItem), true)
    eq([(await run(fxR, { cleanup: c })).warnings, ver(fxR), ex(retItem)], [[], 1, false])
    const [fxF1, fxF2, fxF3] = [makeFx(), makeFx(), makeFx()]
    void (mkd(fxF1.txDir), wr(txF(fxF1, 'tx.json.stage'), 'FOREIGN-TX'))
    await run(fxF1, { cleanup: c })
    eq([rd(txF(fxF1, 'tx.json.stage')), ver(fxF1)], ['FOREIGN-TX', undefined])
    wr(`${fxF2.marker}.stage`, 'FOREIGN-MK')
    await expect(run(fxF2, { cleanup: c })).rejects.toThrow()
    eq([rd(`${fxF2.marker}.stage`), ver(fxF2)], ['FOREIGN-MK', undefined])
    const rDir3 = join(dirname(fxF3.profile.home), '.cleanup-retire')
    void (seed(fxF3, orig, orig), mkd(rDir3), wr(join(rDir3, 'item'), 'FOREIGN-RET'))
    const rF3 = await run(fxF3, { cleanup: c })
    eq(
      [hasC(rF3, 'retained-conflict'), rd(join(rDir3, 'item')), ver(fxF3)],
      [true, 'FOREIGN-RET', undefined]
    )
    for (const isLoc of [false, true]) {
      const [fx, hk] = [makeFx(), vi.fn()]
      void (isLoc ? seedL(fx, orig, orig) : seed(fx, orig, orig))
      const item = join(dirname(fx.profile.home), '.cleanup-retire', 'item')
      await failUnlinkOnce(item, () => run(fx, { cleanup: c }))
      for (const body of [JSON.stringify({ apiKeyHelper: 'own', model: 'b' }), 'FOREIGN-RET']) {
        wr(item, body)
        const r = await run(fx, { cleanup: c, hooks: hk })
        eq([hasC(r, 'retained-conflict'), calls(hk), ver(fx)], [true, 0, undefined])
        eq([ex(txF(fx, 'tx.json')), rd(item)], [true, body])
      }
    }
    const [fx5, hooks5, before] = [makeFx(), vi.fn(), fake.count()]
    const resP = await run(fx5, { cleanup: c, resume: true, hooks: hooks5 })
    eq(
      [resP.outcome, resP.warnings[0]?.code, calls(hooks5), fake.count()],
      ['refused', 'locked', 0, before]
    )
    wrJ(fx5.marker, { version: 1, accountId: 'acct-1', runtime: 'host', cleanupVersion: 1 })
    const resD = await run(fx5, { cleanup: c, hooks: hooks5 })
    eq([resD.outcome, calls(hooks5), fake.count()], ['prepared', 1, before])
  })

  it.runIf(process.env.ORCA_JOURNAL_NATIVE_LOCK_TEST === '1' && process.platform === 'linux')(
    'verifies real Linux Btrfs native journal-file-lock across crash, EACCES, missing stage & home-swap',
    async () => {
      const c: CleanupOptions = { program: await nativeFileLockBinaryPath() }
      const src = { theme: 'dark', apiKeyHelper: '/bin/k' }
      const priv = { env: { ANTHROPIC_API_KEY: 'sk' } }
      const fx1 = makeFx(true)
      void (seed(fx1, src, src, { theme: sha('old') }), seedL(fx1, priv, priv))
      await run(fx1, { cleanup: { ...c, onStep: onceStep('after-install', () => boom('n')) } })
      await deny(fx1.sSet, async () => {
        const r = await run(fx1, { cleanup: c })
        eq([r.surfaces['settings.json'], ver(fx1)], ['failed', undefined])
      })
      const ok1 = await run(fx1, { cleanup: c })
      eq([ok1.outcome, ok1.warnings, ver(fx1)], ['prepared', [], 1])
      eq([rdJ(fx1.mSet), ex(fx1.mLoc), ex(txF(fx1, 'tx.json'))], [{ theme: 'dark' }, false, false])
      eq(ex(txF(fx1, 'tx.lock')), true)
      const fx2 = makeFx(true)
      seed(fx2, src, src)
      await deny(fx2.mSet, async () => {
        const r = await run(fx2, { cleanup: c })
        eq([r.surfaces['settings.json'], ex(txF(fx2, 'tx.json'))], ['failed', false])
      })
      try {
        const denyH = onceStep('after-hold', () => fs.chmodSync(fx2.pSet, 0o000))
        const rH = await run(fx2, { cleanup: { ...c, onStep: denyH } })
        eq([rH.surfaces['settings.json'], ex(fx2.mSet), rdJ(fx2.mSet)], ['failed', true, src])
      } finally {
        fs.chmodSync(fx2.pSet, 0o600)
      }
      const r2 = await run(fx2, { cleanup: c })
      eq([r2.warnings, rdJ(fx2.mSet), ver(fx2)], [[], { theme: 'dark' }, 1])
      const fx3 = makeFx(true)
      seed(fx3, src, { ...src, only: 'unique' }, {})
      await run(fx3, { cleanup: { ...c, onStep: onceStep('after-hold', () => boom('mh')) } })
      rm(txF(fx3, 's0-stage'))
      const r3 = await run(fx3, { cleanup: c })
      eq([r3.warnings, ver(fx3), rdJ(fx3.mSet)], [[], 1, { theme: 'dark', only: 'unique' }])
      const [fx4, hkN] = [makeFx(true), vi.fn()]
      void (wr(join(fx4.defaultHome, 'CLAUDE.md'), 'm\n'), seed(fx4, src, src))
      const swN = onceStep(
        'after-hold',
        () => (ren(fx4.profile.home, join(fx4.root, 'p')), mkd(fx4.profile.home))
      )
      const r4 = await run(fx4, { cleanup: { ...c, onStep: swN }, hooks: hkN })
      eq([hasC(r4, 'retained-conflict'), fs.readdirSync(fx4.profile.home)], [true, []])
      eq(hkN.mock.calls.length, 0)
    }
  )
})
