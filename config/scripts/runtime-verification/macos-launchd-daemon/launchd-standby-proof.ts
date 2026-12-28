// The Node copy kept ready behind the Bun daemon: does a hung Bun find it, what does it cost, and what can break it.
import { ChildProcess, execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statfsSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import {
  prepareNodeStandbyCopy,
  startNodeDaemonStandby
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-preparation'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { findReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { removeUnusedMacDaemonJitCopies } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-install'
import { prestageDaemonJitRuntime } from '../../../../src/main/bun-runtime/daemon-jit-delivery'
import { startApp } from './launchd-one-strike-proof'
import {
  appPath,
  fallbacks,
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  launch,
  plantBrokenJitCopy,
  prepareCopy,
  profile,
  proveIdentity,
  publishAsset,
  quitApp,
  selectRuntime,
  stop
} from './launchd-proof-app'
import {
  check,
  launchdService,
  registeredHelpers,
  run,
  runtimeOf
} from './macos-process-inspection'

const ROUNDS = Number(process.env.PAIRS ?? 60)
const STALL_MS = 15_000

type Step = { at: number; step: string; ms?: number; code?: number | null }
let steps: Step[] | null = null
let stepsFrom = 0

/** Every program this process starts, with its start and duration; says what a slow codesign is doing. */
export function logSteps(): void {
  const original = Reflect.get(ChildProcess.prototype, 'spawn')
  Reflect.set(
    ChildProcess.prototype,
    'spawn',
    function (this: ChildProcess, options: { file: string; args?: string[] }) {
      const at = performance.now()
      const args = (options.args ?? []).slice(1)
      const result = original.call(this, options)
      const into = steps
      if (into && /codesign|\/cp$|launchctl|plutil|lsof|lsregister|dwarfdump/.test(options.file)) {
        const name = options.file.split('/').at(-1)
        const step: Step = {
          at: Math.round(at - stepsFrom),
          step: `${name} ${args.filter((a) => /^-|^bootstrap$|^bootout$|^print$|^kickstart$/.test(a)).join(' ')}`.trim()
        }
        into.push(step)
        const watch =
          name === 'codesign' && args.includes('--verify')
            ? setTimeout(() => explainStall(this.pid ?? 0), STALL_MS)
            : undefined
        this.once('exit', (code) => {
          clearTimeout(watch)
          step.ms = Math.round(performance.now() - at)
          step.code = code
        })
      }
      return result
    }
  )
}

function explainStall(pid: number): void {
  execFile(
    '/bin/sh',
    [
      '-c',
      `ps -o pid,stat,%cpu,time,etime -p ${pid}; uptime; vm_stat | head -8; sudo /usr/bin/sample ${pid} 1 2>/dev/null | sed -n '1,70p'; ps -Aro %cpu,time,comm | head -10; iostat -d -c 2 -w 1`
    ],
    { timeout: 20_000, maxBuffer: 1 << 22 },
    (_error, stdout) =>
      console.log(`[stall] codesign ${pid} over ${STALL_MS} ms\n${stdout}[/stall]`)
  )
}

async function timed<T>(work: () => Promise<T>): Promise<{ steps: Step[]; ms: number; value: T }> {
  const mine: Step[] = []
  steps = mine
  stepsFrom = performance.now()
  try {
    const value = await work()
    return { steps: mine, ms: Math.round(performance.now() - stepsFrom), value }
  } finally {
    steps = null
  }
}

const brief = (list: Step[]): string =>
  list
    .filter(({ step }) => !step.startsWith('launchctl print'))
    .map(({ at, step, ms, code }) => `${at}+${ms ?? 'open'} ${step}${code ? ` (${code})` : ''}`)
    .join(' | ')

/** A Bun daemon that hangs, with the Node copy prepared (`kept`) and without it (`cold`, as before). */
export async function countStandbyForks(): Promise<void> {
  const problems: string[] = []
  for (let round = 0; round < ROUNDS; round++) {
    for (const kind of round % 2 ? (['cold', 'kept'] as const) : (['kept', 'cold'] as const)) {
      freshProfile(`standby-${kind}`)
      profile.version = JIT_VERSION
      fallbacks.length = 0
      const root = getMacDaemonBundleRoot(profile.userData)
      await plantBrokenJitCopy('hangs')
      const row: Record<string, unknown> = { round, kind, load: Number(loadavg()[0].toFixed(1)) }
      if (kind === 'kept') {
        const prepared = await timed(() =>
          prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
        )
        row.prepareMs = prepared.ms
        row.prepareSteps = brief(prepared.steps)
        // The next app start holds no claim, so only the record protects the copy.
        for (const name of readdirSync(root)) {
          releaseMacDaemonCopy(join(root, name))
        }
      }
      selectRuntime('bun-jit')
      run('/usr/bin/sudo', ['/usr/sbin/purge'])
      try {
        const started = await timed(launch)
        const { session, readyMs } = started.value
        Object.assign(row, {
          readyMs,
          fork: getLastMacDaemonForkReason(),
          runtime: runtimeOf(session.pid),
          launchd: launchdService(session.pid) !== '',
          verifiesInLaunch: started.steps.filter(({ step }) => step.includes('--verify')).length,
          steps: brief(started.steps)
        })
        if (kind === 'kept') {
          await proveIdentity(session, 'node')
        }
        await stop(session)
      } catch (error) {
        row.failed = String(error).slice(0, 300)
        if (kind === 'kept') {
          problems.push(`round ${round}: ${row.failed}`)
        }
      }
      console.log(`[standby] ${JSON.stringify(row)}`)
      await delay(1000)
      rmSync(profile.userData, { recursive: true, force: true })
    }
  }
  check(problems.length === 0, `every kept copy is used ${problems.join('; ')}`)
}

const standbyIn = (root: string): string | undefined =>
  readdirSync(root)
    .map((name) => join(root, name))
    .find((path) => !path.includes('.staging-') && existsSync(join(path, 'standby-for')))
const leftovers = (root: string): string[] =>
  existsSync(root) ? readdirSync(root).filter((n) => /staging|lock/.test(n)) : []

/** Another Orca process that prepares the copy in a profile it did not create. */
function otherOrca(userData: string): ChildProcess {
  return spawn(
    process.execPath,
    [process.argv[1], appPath, 'standby-child', join(userData, 'child.json')],
    {
      env: { ...process.env, ORCA_PROOF_USER_DATA: userData },
      stdio: 'inherit'
    }
  )
}
export async function prepareAsOtherOrca(): Promise<void> {
  profile.userData = process.env.ORCA_PROOF_USER_DATA ?? ''
  profile.version = JIT_VERSION
  await prepareNodeStandbyCopy(
    getMacDaemonBundleRoot(profile.userData),
    JIT_VERSION,
    AbortSignal.timeout(120_000)
  )
}
const ended = (child: ChildProcess): Promise<unknown> =>
  new Promise((resolve) => child.once('exit', (code, signal) => resolve(signal ?? code)))

export async function proveStandbyEdges(): Promise<void> {
  const free = (path: string): number => {
    const { bavail, bsize } = statfsSync(path)
    return Math.round((bavail * bsize) / 1048576)
  }
  const verifiable = (directory: string): boolean => {
    run('/usr/bin/codesign', [
      '--verify',
      '--strict',
      join(directory, 'app.noindex', 'Orca Agents.app')
    ])
    return true
  }

  // Cost.
  freshProfile('standby-cost')
  let root = getMacDaemonBundleRoot(profile.userData)
  const knownBefore = registeredHelpers().join('\n')
  run('/bin/sync', [])
  const freeBefore = free(profile.userData)
  const cost = await timed(() =>
    prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
  )
  run('/bin/sync', [])
  const costCopy = standbyIn(root) ?? ''
  check(costCopy, `the copy is ready after ${cost.ms} ms: ${brief(cost.steps)}`)
  console.log(
    `[cost] free ${freeBefore} -> ${free(profile.userData)} MB, du ${run('/usr/bin/du', ['-sm', costCopy]).split('\t')[0]} MB; ${run('/bin/sh', ['-c', `/usr/bin/time -l /usr/bin/codesign --verify --strict "${costCopy}/app.noindex/Orca Agents.app" 2>&1 | grep -E 'real|maximum resident'`]).replace(/\s+/g, ' ')}`
  )
  check(registeredHelpers().join('\n') === knownBefore, 'preparing it registers nothing with macOS')
  const again = await timed(() =>
    prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
  )
  check(
    !again.steps.some(({ step }) => step.includes('--verify')),
    `a second pass finds it: ${again.ms} ms, ${brief(again.steps)}`
  )

  // The app quits midway.
  freshProfile('standby-quit')
  root = getMacDaemonBundleRoot(profile.userData)
  const quit = new AbortController()
  setTimeout(() => quit.abort(), Math.max(60, cost.ms * 0.5))
  const quitResult = await prepareNodeStandbyCopy(root, JIT_VERSION, quit.signal).then(
    () => 'finished',
    () => 'stopped'
  )
  check(quitResult === 'stopped', 'quitting stops it')
  check(
    !standbyIn(root) && leftovers(root).length === 0,
    `nothing half-made stays (${leftovers(root)})`
  )
  await prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
  check(verifiable(standbyIn(root) ?? ''), 'the next app start makes it')

  // The app is killed midway.
  freshProfile('standby-killed')
  root = getMacDaemonBundleRoot(profile.userData)
  const victim = otherOrca(profile.userData)
  const died = ended(victim)
  while (leftovers(root).length === 0 && victim.exitCode === null) {
    await delay(5)
  }
  await delay(Math.min(200, cost.ms * 0.2))
  victim.kill('SIGKILL')
  check((await died) === 'SIGKILL', `another Orca died midway and left ${leftovers(root).join()}`)
  check(!standbyIn(root), 'what it left does not count as checked')
  await plantBrokenJitCopy('hangs')
  await prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
  selectRuntime('bun-jit')
  const afterKill = await launch()
  await proveIdentity(afterKill.session, 'node')
  await stop(afterKill.session)
  for (let i = 0; i < 60 && leftovers(root).length > 0; i++) {
    await delay(500)
  }
  check(leftovers(root).length === 0, 'the next launch clears what the dead one left')

  // Several Orcas at once.
  freshProfile('standby-many')
  root = getMacDaemonBundleRoot(profile.userData)
  const results = await Promise.all([
    ...[1, 2, 3].map(() => ended(otherOrca(profile.userData))),
    prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000)).then(() => 0)
  ])
  check(results.join() === '0,0,0,0', `four at once all finish (${results.join()})`)
  const made = readdirSync(root).filter((n) => n.startsWith('terminal-host-'))
  check(made.length === 1, `they share one copy (${made.join()})`)
  check(verifiable(join(root, made[0])), 'and it is whole')

  // A full disk.
  const image = join(process.env.RUNNER_TEMP ?? '/tmp', 'standby-full.dmg')
  const volume = join(process.env.RUNNER_TEMP ?? '/tmp', 'standby-full')
  mkdirSync(volume, { recursive: true })
  run('/usr/bin/hdiutil', [
    'create',
    '-size',
    '60m',
    '-fs',
    'APFS',
    '-volname',
    'full',
    '-ov',
    image
  ])
  run('/usr/bin/hdiutil', ['attach', image, '-nobrowse', '-mountpoint', volume])
  try {
    profile.userData = join(volume, 'user-data')
    mkdirSync(profile.userData, { mode: 0o700 })
    root = getMacDaemonBundleRoot(profile.userData)
    const room = free(volume)
    const full = await prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000)).then(
      () => 'finished',
      (error: unknown) => String(error)
    )
    check(full.includes('Could not copy'), `a full disk refuses it: ${full}`)
    await delay(1000)
    check(
      !standbyIn(root) && leftovers(root).length === 0 && room - free(volume) < 5,
      `and gets its space back (${room} -> ${free(volume)} MB)`
    )
  } finally {
    run('/usr/bin/hdiutil', ['detach', '-force', volume])
    rmSync(image, { force: true })
  }

  // The real delivery, clean-up, switching off and an update.
  freshProfile('standby-delivery')
  root = getMacDaemonBundleRoot(profile.userData)
  await publishAsset('good')
  await startApp(INSTALLED_VERSION)
  const old = await launch()
  await prestageDaemonJitRuntime(JIT_VERSION)
  check(!standbyIn(root), 'fetching the next version ahead prepares no Node copy')
  await stop(old.session)
  // As in a new app process, which has claimed nothing.
  for (const name of readdirSync(root)) {
    releaseMacDaemonCopy(join(root, name))
  }
  await startApp(JIT_VERSION)
  const bun = await timed(launch)
  await proveIdentity(bun.value.session, 'bun-jit')
  check(
    !bun.steps.some(({ step }) => /--verify|^cp/.test(step)),
    `the start itself copies and checks nothing: ${bun.value.readyMs} ms, ${brief(bun.steps)}`
  )
  const launchedAt = performance.now()
  while (!standbyIn(root) && performance.now() - launchedAt < 150_000) {
    await delay(500)
  }
  const kept = standbyIn(root) ?? ''
  check(
    kept,
    `the app prepared it by itself ${Math.round(performance.now() - launchedAt)} ms after the start`
  )
  await stop(bun.value.session)
  releaseMacDaemonCopy(kept)
  const second = await launch()
  await proveIdentity(second.session, 'bun-jit')
  await delay(8_000)
  check(existsSync(join(kept, 'standby-for')), "a Bun start's clean-up leaves it")
  const slowBun = startNodeDaemonStandby(root, 'daemon-entry.js', Date.now() + 30_000, undefined)
  await delay(4_000)
  await slowBun.discard()
  check(existsSync(join(kept, 'standby-for')), 'a slow Bun start that succeeds leaves it')
  await stop(second.session)
  quitApp()

  // Switched off: Bun's copy goes, Node starts from the copy that is ready.
  releaseMacDaemonCopy((await findReadyMacDaemonJitCopy(root, JIT_VERSION)) ?? '')
  await removeUnusedMacDaemonJitCopies(root, JIT_VERSION, 'off')
  check(!(await findReadyMacDaemonJitCopy(root, JIT_VERSION)), 'switching off deletes the Bun copy')
  selectRuntime('node')
  const off = await timed(launch)
  await proveIdentity(off.value.session, 'node')
  check(
    !off.steps.some(({ step }) => step.includes('--verify')),
    `and Node starts from the ready copy in ${off.value.readyMs} ms`
  )
  await stop(off.value.session)

  // An update: the copy belongs to the version before.
  await prepareCopy('bun-jit')
  await prepareNodeStandbyCopy(root, JIT_VERSION, AbortSignal.timeout(120_000))
  releaseMacDaemonCopy(kept)
  profile.version = '1.4.326'
  await plantBrokenJitCopy('exits')
  selectRuntime('bun-jit')
  const { removed } = await cleanAsNextVersion(root, kept)
  check(removed, "the next version's clean-up removes the stale copy")
  console.log('[edges] done')
}

/** The lab has one signed app, so the next version's launch would reuse this very copy; run only its clean-up. */
async function cleanAsNextVersion(root: string, stale: string): Promise<{ removed: boolean }> {
  const { retireOtherMacDaemonCopies } =
    await import('../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-retirement')
  // An earlier launch's clean-up would be shared.
  await delay(5_000)
  await retireOtherMacDaemonCopies(root, join(root, 'terminal-host-broken'), 'terminal-host-')
  return { removed: !existsSync(stale) }
}

/** Kept for the lifecycle repeats, whose own steps are not split by launch. */
export async function withSteps(name: string, work: () => Promise<void>): Promise<void> {
  const done = await timed(work)
  console.log(`[steps] ${name} ${done.ms} ms: ${brief(done.steps)}`)
}
