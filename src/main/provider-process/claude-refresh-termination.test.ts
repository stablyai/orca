// @orca-isolated-worker -- spawns native owners and caches process-wide ownership journal state.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join, posix, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { Duplex, type Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as rl from '../claude-accounts/runtime-auth/claude-refresh-lock'
import { withOrcaClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import * as sup from './provider-process-supervisor'
import { spawnManagedProviderProcess } from './managed-provider-process'
import { spawnProviderProcess } from './provider-process-spawn'
import { DirectProviderChild } from './direct-provider-child'
import { publishProviderOwnership, recoverProviderOwnership } from './provider-ownership-journal'
import { sameProviderProcess, sweepOrphanedProviderGroup } from './provider-group-orphan-guard'
import { parsePsProcessRow, type ProviderProcessRow } from './provider-process-row-read'
import { parseProviderExecProcessRow } from './provider-exec-process-row'
import * as openDirMod from '../../shared/open-directory'

const SRC = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')
const rmF = (p: string) => fs.promises.rm(p, { recursive: true, force: true })
const mkT = (p: string) => fs.mkdtempSync(join(tmpdir(), p))
const die = (m: string): never => {
  throw new Error(m)
}
const sock = (s: unknown): Duplex => (s instanceof Duplex ? s : die('sock'))
type Diag = { err?: unknown; exit?: string; stderr: () => string; ee: NodeJS.EventEmitter }
const track = (ee: NodeJS.EventEmitter, er: Readable | (() => string) | null): Diag => {
  let buf = ''
  const stderr = typeof er === 'function' ? er : () => buf
  void (er && typeof er !== 'function' && er.on('data', (c: Buffer) => void (buf += c.toString())))
  const d: Diag = { stderr, ee }
  const onX = (c: number | null, g: string | null) => void (d.exit ??= `${c}/${g}`)
  return (
    ee
      .on('error', (e) => void (d.err ??= e))
      .once('exit', onX)
      .once('close', onX),
    d
  )
}
const readLine = (s: Readable, d?: Diag): Promise<string> =>
  new Promise((done, rej) => {
    const f = (w: string) =>
      rej(new Error(`${w} exit=${d?.exit ?? ''} err=${String(d?.err ?? '')} ${d?.stderr() ?? ''}`))
    if (d?.err || s.readableEnded || s.destroyed) {
      return f(d?.err ? 'launch error' : 'premature EOF')
    }
    let t = ''
    const off = () => (s.off('data', onD).off('end', onE).off('close', onE), s.off('error', onX))
    const doneOr = (fn: () => void) => (off(), d?.ee.off('error', onX), fn())
    const onD = (c: Buffer) =>
      (t += c.toString()).includes('\n') && doneOr(() => done(t.slice(0, t.indexOf('\n'))))
    const [onE, onX] = [() => doneOr(() => f('EOF')), (e: unknown) => doneOr(() => f(String(e)))]
    s.on('data', onD).once('end', onE).once('close', onE).once('error', onX)
    d?.ee.once('error', onX)
  })
const within = (t0: number, lo: number, hi: number, m = performance.now() - t0) =>
  expect(m >= lo && m < hi).toBe(true)
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')
const closedOf = (ee: NodeJS.EventEmitter) => new Promise((d) => ee.once('close', d))
const w600 = (f: string, s: string) => fs.writeFileSync(f, s, { mode: 0o600 })
const zap = (p: number) => {
  try {
    void (process.kill(p, 'SIGCONT'), process.kill(p, 'SIGKILL'))
  } catch {}
}

describe('claude refresh-lock detection, orphan guard, and Darwin fallback parsers', () => {
  it('honors agentId, entrypoint, basenames, skips win32 lookups, and encodes v2 argv', () => {
    const [cwd, env] = ['/tmp/work dir', { HOME: '/tmp/home', CLAUDE_CONFIG_DIR: 'sub "cfg" café' }]
    const exp = posix.resolve(cwd, 'sub "cfg" café', '.oauth_refresh.lock')
    const wLock = 'C:\\Users\\Ada\\.claude\\.oauth_refresh.lock'
    const rows: [string, Record<string, string>, string | undefined, NodeJS.Platform, unknown][] = [
      ['node', env, 'claude', 'linux', exp],
      ['/usr/bin/claude', env, 'codex', 'linux', undefined],
      ['node', withOrcaClaudeChatEntrypoint(env, 'linux'), undefined, 'linux', exp],
      ['C:\\bin\\claude.cmd', { userprofile: 'C:\\Users\\Ada' }, undefined, 'win32', wLock],
      ['/usr/bin/claude-code', env, undefined, 'linux', undefined]
    ]
    for (const [cmd, e, id, p, want] of rows) {
      const d = p === 'win32' ? 'C:\\repo' : cwd
      expect(rl.refreshLockForLaunch(cmd, e, d, id, p).claudeRefreshLock).toBe(want)
    }
    const spec = (cmd: string, e: Record<string, string>, p: NodeJS.Platform) =>
      sup.createProviderSpawnSpec({ command: cmd, args: ['--print'], cwd: '/tmp/work' }, e, p)
    const c = spec('/usr/bin/claude', { HOME: '/tmp/home' }, 'linux')
    const o = spec('/usr/bin/codex', { HOME: '/tmp/home' }, 'linux')
    const v2L = '/tmp/home/.claude/.oauth_refresh.lock'
    const gotL = [c.args[0], c.args[5], c.args[6], o.args[0], o.claudeRefreshLock]
    expect(gotL).toEqual(['--cli-input-fd7-refresh-v2', v2L, '--', '--cli-input-fd7', undefined])
    const winEnv = { USERPROFILE: 'C:\\Users\\Ada' }
    const s1 = spec('node.exe', withOrcaClaudeChatEntrypoint(winEnv, 'win32'), 'win32')
    const s2 = spec('C:\\bin\\claude.cmd', winEnv, 'win32')
    const wRes = [s1.args, s2.args, s1.claudeRefreshLock ?? s2.claudeRefreshLock]
    expect(wRes).toEqual([['--print'], ['--print'], undefined])
  })
  it('refuses group kill on conflicting leader and parses Darwin fallback zombie rows', async () => {
    type Res = ProviderProcessRow['startResolution']
    const row = (pid: number, ppid: number, startedAt: string, r: Res) =>
      ({ pid, ppid, pgid: pid, startedAt, startResolution: r }) satisfies ProviderProcessRow
    const leader = row(4000, 1, 'clock-tick:100', 'clock-tick')
    const watcher = row(4001, 4000, 'clock-tick:101', 'clock-tick')
    const sent: (NodeJS.Signals | 0)[] = []
    const sweep = (lRow: ProviderProcessRow | null) => {
      const readProcessRow = async (p: number) => (p === 4000 ? lRow : { ...watcher, zombie: true })
      const signalGroup = (_g: number, s: NodeJS.Signals | 0) => void sent.push(s)
      const id = { pgid: 4000, leader, watcher }
      return sweepOrphanedProviderGroup(id, { signalGroup, readProcessRow })
    }
    const c = await sweep({ ...leader, startedAt: 'clock-tick:999' })
    expect([c, sent]).toEqual(['refused', [0]])
    sent.length = 0
    expect([await sweep(null), sent]).toEqual(['killed', [0, 'SIGKILL']])
    const expSec = row(4001, 4000, '2026-12-21T04:00:00.000Z', 'second')
    const expUs = row(4001, 4000, 'microsecond:1700000000:123456', 'microsecond')
    const ok = (e: ProviderProcessRow, r: ReturnType<typeof parsePsProcessRow>) =>
      typeof r === 'object' && r !== null ? `${sameProviderProcess(e, r)}:${!!r.zombie}` : 'bad'
    expect([
      ok(expSec, parsePsProcessRow(4001, ' 4001 4000 4001 -1 S Mon Dec 21 04:00:00 2026\n')),
      ok(expSec, parsePsProcessRow(4001, ' 4001 4000 4001 -1 Z+ Mon Dec 21 04:00:00 2026\n')),
      ok(expUs, parseProviderExecProcessRow(4001, '4001 4000 4001 1700000000 123456 0\n')),
      ok(expUs, parseProviderExecProcessRow(4001, '4001 4000 4001 1700000000 123456 1\n'))
    ]).toEqual(['true:false', 'true:true', 'true:false', 'true:true'])
  })
})

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'native POSIX v2 refresh-lock watcher and session input relay',
  () => {
    let [buildDir, bin, sBin, dir, lock] = ['', '', '', '', '']
    const [rawChildren, timers]: [ChildProcess[], NodeJS.Timeout[]] = [[], []]
    const extraPids: number[] = []
    const after = (ms: number, fn: () => void) => void timers.push(setTimeout(fn, ms))
    beforeAll(() => {
      bin = join((buildDir = mkT('orca-provider-exec-v2-')), 'orca-provider-exec')
      const base = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-pthread']
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [...base, SRC, '-o', bin])
      if (process.platform === 'linux') {
        sBin = join(buildDir, 'orca-provider-exec-static')
        const st = ['-static', SRC, '-Wl,--whole-archive', '-lpthread', '-Wl,--no-whole-archive']
        execFileSync('cc', [...base, ...st, '-o', sBin])
      }
    })
    beforeEach(() => void ((dir = mkT('orca-refresh-')), (lock = join(dir, '.oauth_refresh.lock'))))
    afterEach(() => {
      void (vi.restoreAllMocks(), extraPids.splice(0).forEach(zap))
      timers.splice(0).forEach(clearTimeout)
      rawChildren.splice(0).forEach((c) => c.kill('SIGKILL'))
      return rmF(dir)
    })
    afterAll(() => rmF(buildDir))
    const nEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1' })
    const cEnv = () =>
      withOrcaClaudeChatEntrypoint({ ...nEnv(), CLAUDE_CONFIG_DIR: dir }, process.platform)
    function spawnV2(args: string[], cli: string) {
      const stdio: ('ignore' | 'pipe')[] = ['ignore', ...Array<'pipe'>(7).fill('pipe')]
      const argv = ['--cli-input-fd7-refresh-v2', ...args, '--', process.execPath, '-e', cli]
      const child = spawn(bin, argv, { env: nEnv(), stdio })
      const [d, io] = [
        track(child, child.stderr),
        (rawChildren.push(child), child.stdio.slice(3, 8).map(sock))
      ]
      const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
      const line = async () => {
        const next = await lines.next()
        return next.done ? die(`EOF exit=${d.exit ?? ''} ${d.stderr()}`) : next.value
      }
      return { child, io, d, line }
    }
    async function readyV2(args: string[], cli: string) {
      const p = spawnV2(args, cli)
      const [owner, gate, , outcome, input] = (await readLine(p.io[2], p.d), p.io)
      expect((gate.write('g\n'), await p.line())).toBe('READY')
      const [outP, ownP] = [readLine(outcome, p.d), readLine(owner, p.d)]
      return { owner, input, line: p.line, outP, ownP }
    }
    const expectDone = async (p: { outP: Promise<string>; ownP: Promise<string> }, c: number) =>
      expect(JSON.parse(await p.outP).code === c && (await p.ownP) === 'group-absent').toBe(true)
    const sArgs = (a = '50', b = '500', c = 'stdin-end') => [a, b, 'session', c, lock]
    const cmdFor = (cli: string) => ({ command: process.execPath, args: ['-e', cli], cwd: dir })
    type MOpts = Partial<Parameters<typeof spawnManagedProviderProcess>[1]> & { site: string }
    const spawnM = (cli: string, opts: MOpts) => {
      const gracefulExitMs = sup.PROVIDER_SUPERVISOR_MAX_STOP_MS
      const policy = () => ({ gracefulExitMs, forcedExitMs: 1_000, signalSupervisorOnClose: false })
      const base = { allowHost: false, ownerExecutable: bin, inheritedEnv: cEnv(), policy }
      const managed = spawnManagedProviderProcess(cmdFor(cli), { ...base, ...opts })
      const d = track(managed.child, () => managed.stderrTail())
      return { managed, line: () => readLine(managed.child.stdout, d) }
    }
    const spawnD = (script: string, stdinEndGraceMs = 700, sigtermGraceMs = 100) => {
      const o = { ownerExecutable: bin, stdinEndGraceMs, sigtermGraceMs }
      const sp = sup.createProviderSpawnSpec(cmdFor(script), cEnv(), process.platform, o)
      const ch = spawnProviderProcess(sp, undefined, false)
      const d = track(ch, ch.stderr)
      return { ch, line: () => readLine(ch.stdout, d) }
    }

    it('clears non-fresh locks, bounds stalled 1 MiB, holds late lock on 1 MiB drain', async () => {
      const bad = spawn(bin, [...sArgs('100', '500').slice(0, 4), 'rel/.lock', '--', '/bin/true'])
      expect(await new Promise((d) => (rawChildren.push(bad), bad.once('exit', d)))).toBe(64)
      const cli =
        "console.log('READY');process.stdin.resume();process.stdin.on('end',()=>{console.log('EOF_OK');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      for (const m of ['missing', 'stale', 'symlink'] as const) {
        await rmF(lock)
        const setSt = () => (fs.mkdirSync(lock), fs.utimesSync(lock, 1e6, 1e6))
        void (m === 'stale' ? setSt() : m === 'symlink' && fs.symlinkSync(dir, lock))
        const ownerExecutable = m === 'missing' ? sBin || bin : bin
        const s = spawnM(cli, { site: `r-${m}`, ownerExecutable })
        const ch = s.managed.child
        const [rdy, eofP, t0] = [await s.line(), s.line(), performance.now()]
        const got = [ch instanceof DirectProviderChild, ch.refreshProtected, rdy]
        const end = [(await s.managed.close()).root, s.managed.exitStatus?.code, await eofP]
        expect([...got, ...end]).toEqual([true, true, 'READY', 'exited', 23, 'EOF_OK'])
        within(t0, 0, 600)
      }
      await rmF(lock)
      const st = spawnD("setInterval(()=>{},1e4);process.on('SIGTERM',()=>{});console.log('READY')")
      expect(await st.line()).toBe('READY')
      const [tStall, stDone] = [performance.now(), closedOf(st.ch)]
      await (st.ch.stdin.end(Buffer.alloc(1_048_576, 65)), stDone)
      within(tStall, 650, 1_800)
      expect([st.ch.groupVerdict, Object.hasOwn(st.ch.stdin, 'end')]).toEqual(['exited', false])
      const lateCli = `const fs=require('node:fs'),h=require('node:crypto').createHash('sha256');let n=0;console.log('READY');setTimeout(()=>{process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>{const ex=fs.existsSync(${JSON.stringify(lock)});console.log(n+':'+h.digest('hex')+':'+ex);process.exit(ex?42:0)})},300)`
      const late = spawnD(lateCli, 900)
      expect(await late.line()).toBe('READY')
      const big = Buffer.alloc(1_048_576, 66)
      const [tLate, lateDone] = [performance.now(), closedOf(late.ch)]
      void (after(100, () => fs.mkdirSync(lock)), after(550, () => void rmF(lock)))
      const lLine = (late.ch.stdin.end(big), await late.line())
      within(tLate, 520, 1_500)
      await lateDone
      const res = [lLine, late.ch.exitCode, late.ch.groupVerdict]
      expect(res).toEqual([`1048576:${sha(big)}:false`, 0, 'exited'])
    })
    it('holds session EOF/TERM for fresh locks and keeps one-shot direct', async () => {
      fs.mkdirSync(lock)
      const holdCli =
        "let b='';console.log('READY');process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{console.log('GOT:'+b);process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      const s = spawnM(holdCli, { site: 'refresh-hold' })
      const [rdy, gotP, t0] = [await s.line(), s.line(), performance.now()]
      void (s.managed.child.stdin.write('final-frame'), after(250, () => void rmF(lock)))
      const hold = [rdy, (await s.managed.close()).root, s.managed.exitStatus?.code, await gotP]
      expect(hold).toEqual(['READY', 'exited', 23, 'GOT:final-frame'])
      within(t0, 220, 900)
      const tfCli =
        "setInterval(()=>{},1e4);console.log('READY');process.on('SIGTERM',()=>console.log('TERM_ACK'));process.stdin.resume();process.stdin.on('end',()=>{console.log('EOF_LATE');process.exit(23)})"
      const tf = await readyV2(sArgs('500', '1500'), tfCli)
      expect((tf.owner.write('term\n'), await tf.line())).toBe('TERM_ACK')
      const tTerm = (fs.writeFileSync(lock, 'fresh-during-term'), performance.now())
      void (after(250, () => void rmF(lock)), tf.input.end())
      expect(await tf.line()).toBe('EOF_LATE')
      within(tTerm, 220, 900)
      await expectDone(tf, 23)
      fs.mkdirSync(lock)
      const oneCli =
        "let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{console.log('ECHO:'+b);process.exit(0)})"
      const o = spawnM(oneCli, { site: 'refresh-oneshot', lifetime: 'one-shot' })
      await o.managed.child.ready
      const [echoP, t1] = [o.line(), performance.now()]
      await (o.managed.child.stdin.end('hello-oneshot'), o.managed.exitPromise)
      expect([await echoP, o.managed.exitStatus?.code]).toEqual(['ECHO:hello-oneshot', 0])
      within(t1, 0, 600)
    })
    // Runs two real 1,000 ms native monotonic refresh-lock deadlines back-to-back.
    it('enforces the single 1,000 ms cap across persistent locks and two-stage grace', async () => {
      fs.writeFileSync(lock, 'active-save')
      const cli =
        "setInterval(()=>{},1e4);console.log('READY');process.stdin.resume();process.stdin.on('end',()=>console.log('EOF_AT'));process.on('SIGTERM',()=>{console.log('TERM_AT');process.exit(42)})"
      const r1 = await readyV2(sArgs('500', '1500', 'stdin-end-and-sigterm'), cli)
      const t1 = (r1.input.end(), r1.owner.write('stdin-end\n'), performance.now())
      after(150, () => r1.owner.write('term\n'))
      after(300, () => r1.owner.write('term-brief\n'))
      const l1 = await r1.line()
      expect(l1 === 'EOF_AT' ? await r1.line() : l1).toBe('TERM_AT')
      within(t1, 900, 1500)
      await expectDone(r1, 42)
      await rmF(lock).then(() => fs.mkdirSync(lock))
      const r2 = await readyV2(sArgs('200', '1500'), cli)
      const t2 = (r2.input.end(), after(250, () => void rmF(lock)), performance.now())
      expect(await r2.line()).toBe('EOF_AT')
      within(t2, 220, 900)
      expect((fs.mkdirSync(lock), await r2.line())).toBe('TERM_AT')
      within(t2, 1100, 1650)
      await expectDone(r2, 42)
    }, 20_000)
    // Exercises real 5 s watcher-SIGSTOP fallback expiry after leader exit.
    it('reaps watcher death, batches 100 v2 retries, recovers journals, reaps SIGSTOP tool', async () => {
      fs.writeFileSync(lock, 'active-save')
      const wdCli =
        "setInterval(()=>{},12e3);process.stdin.resume();process.on('SIGTERM',()=>{});console.log('READY')"
      const wd = spawnM(wdCli, { site: 'refresh-watcher-death' })
      expect(await wd.line()).toBe('READY')
      const [dc, tKill] = [wd.managed.child, performance.now()]
      void (dc.kill('SIGTERM'), dc.requestNativeClose?.('term-brief'))
      await (after(100, () => process.kill(dc.watcherPid!, 'SIGKILL')), wd.managed.exitPromise)
      within(tKill, 0, 2_600)
      expect(dc.groupVerdict).toBe('exited')
      await rmF(lock)
      const bootId = '11111111-2222-3333-4444-555555555555'
      const mkJ = (sub: string, body: object, count: number) => {
        const d = join(dir, sub)
        fs.mkdirSync(d, { mode: 0o700 })
        const b = JSON.stringify({ ...body, statePath: resolve(d) })
        const paths = Array.from({ length: count }, (_, i) => join(d, `r${i}.json`))
        return (paths.forEach((f) => w600(f, b)), { d, paths })
      }
      const p = spawnV2(sArgs(), "setInterval(()=>{},1e4);console.log('ORPHAN')")
      const [pOwn, pGate, pStat, , pIn] = p.io
      pIn.on('error', () => {})
      const { leaderPid: lp, watcherPid: wp } = JSON.parse(await readLine(pStat, p.d))
      const { identity } = await publishProviderOwnership('', null, lp, wp, p.child.pid!, 2)
      const sr = identity.leader.startResolution
      const owner = { pid: 2, ppid: 1, pgid: 2, startedAt: '0', startResolution: sr }
      const nonce = '22222222-2222-4222-8222-222222222222'
      const rec = { version: 2, nonce, hostname: hostname(), bootId, owner }
      const j100 = mkJ('j100', { ...rec, ...identity }, 100)
      let [opens, visits] = [0, 0]
      const retries: (() => void)[] = []
      const [origO, origT] = [openDirMod.openDirectory, globalThis.setTimeout]
      vi.spyOn(openDirMod, 'openDirectory').mockImplementation(async (dp, o) => {
        const h = (opens++, await origO(dp, o))
        const it = h[Symbol.asyncIterator].bind(h)
        h[Symbol.asyncIterator] = async function* () {
          for await (const e of { [Symbol.asyncIterator]: it }) {
            yield (visits++, e)
          }
        }
        return h
      })
      vi.spyOn(globalThis, 'setTimeout').mockImplementation((cb, ms, ...args) => {
        if (typeof cb !== 'function' || (ms ?? 0) < sup.PROVIDER_SUPERVISOR_MAX_STOP_MS) {
          return origT(cb, ms, ...args)
        }
        const t = origT(() => {}, 0)
        return (retries.push(() => cb(...args)), clearTimeout(t), t)
      })
      await recoverProviderOwnership(j100.d, bootId)
      expect([retries.length, opens, visits]).toEqual([1, 1, 100])
      expect(() => process.kill(lp, 0)).not.toThrow()
      j100.paths.slice(0, 99).forEach((f) => w600(f, '{'))
      const stale = { ...rec, ...identity, bootId: '00000000-0000-4000-8000-000000000000' }
      w600(j100.paths[99], JSON.stringify({ ...stale, statePath: resolve(j100.d) }))
      retries[0]()
      await vi.waitFor(() => expect(fs.existsSync(j100.paths[99])).toBe(false))
      expect(opens <= 2 && visits <= 200).toBe(true)
      vi.restoreAllMocks()
      expect((pGate.write('g\n'), await p.line())).toBe('ORPHAN')
      await (process.kill(wp, 'SIGKILL'), closedOf(pOwn))
      const j2 = mkJ('j2', { ...rec, ...identity }, 1)
      await recoverProviderOwnership(j2.d, bootId)
      expect(fs.readdirSync(j2.d)).toHaveLength(0)
      expect(() => process.kill(-lp, 0)).toThrow()
      const rdy = join(dir, 'tool-ready')
      const body = `process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(rdy)},'1');setTimeout(()=>{},3e4)`
      const cli = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(body)}],{detached:true,stdio:'ignore'});c.unref();const t=setInterval(()=>{if(require('node:fs').existsSync(${JSON.stringify(rdy)})){clearInterval(t);console.log('TOOL:'+c.pid)}},10);setInterval(()=>{},1e4)`
      const s2 = spawnD(cli, 500, 3_000)
      const dc2 = s2.ch instanceof DirectProviderChild ? s2.ch : die('direct')
      const toolPid = Number((await s2.line()).replace('TOOL:', ''))
      const closed = (extraPids.push(dc2.watcherPid!, toolPid), dc2.kill('SIGTERM'), closedOf(dc2))
      await vi.waitFor(() => expect(dc2.leaderExited).toBe(true))
      void (process.kill(dc2.watcherPid!, 'SIGSTOP'), dc2.requestNativeClose('reap'))
      expect(dc2.groupVerdict).not.toBe('exited')
      await closed
      expect(() => process.kill(toolPid, 0)).toThrow()
    }, 25_000)
  }
)
