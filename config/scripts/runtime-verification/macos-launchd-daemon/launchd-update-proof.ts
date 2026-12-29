// Moves live shells between two Bun daemons again and again, and counts how often a start falls back to a fork.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getMacDaemonBundleRoot } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import {
  findReadyMacDaemonJitCopy,
  recordMacDaemonJitReady
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import {
  fallbacks,
  freshProfile,
  JIT_VERSION,
  launch,
  plantBrokenJitCopy,
  prepareCopy,
  profile,
  report,
  selectRuntime,
  stop
} from './launchd-proof-app'
import {
  check,
  codeIdentity,
  commandLine,
  isAlive,
  launchdService,
  run,
  runtimeOf
} from './macos-process-inspection'

const ROUNDS = Number(process.env.ORCA_PROOF_ROUNDS)

const daemonsHere = (): string[] =>
  run('/bin/ps', ['axww', '-o', 'pid=,args='])
    .split('\n')
    .filter((line) => line.includes('daemon-entry') && line.includes(profile.userData))

const beats = (path: string): number[] => readFileSync(path, 'utf8').trim().split('\n').map(Number)

function longestGap(times: number[]): number {
  return Math.max(0, ...times.slice(1).map((time, i) => time - times[i]))
}

async function moveShells(count: number, moves: number): Promise<void> {
  freshProfile(`moves-${count}`)
  profile.version = JIT_VERSION
  selectRuntime('bun-jit')
  await prepareCopy('bun-jit')
  const root = getMacDaemonBundleRoot(profile.userData)
  const first = await findReadyMacDaemonJitCopy(root, JIT_VERSION)
  const kept = join(profile.userData, 'kept-copy')
  run('/bin/cp', ['-cR', first ?? '', kept])
  let { session } = await launch()
  check(runtimeOf(session.pid) === 'bun-jit', `${count} shells start on Bun`)
  const shells: { id: string; pid: string; beat: string }[] = []
  for (let i = 0; i < count; i++) {
    const id = `shell-${i}`
    const beat = join(profile.userData, `beat-${i}`)
    await session.openShell(id)
    const pid = await session.shell(id, 'echo $$')
    // Every fourth one also prints, so output is under way while its daemon is replaced.
    const print = i % 4 === 0 ? 'echo busy;' : ''
    session.client.notify('write', {
      sessionId: id,
      data: `(while kill -0 $$ 2>/dev/null; do date +%s >> "${beat}"; ${print} sleep 1; done) &\r`
    })
    shells.push({ id, pid, beat })
  }
  await delay(3000)
  const problems: string[] = []
  for (let n = 1; n <= moves; n++) {
    const oldPid = session.pid
    session.release()
    await delay(1500)
    profile.version = `1.4.${324 + n}`
    const next = join(root, `terminal-host-move${n}`)
    run('/bin/cp', ['-cR', kept, next])
    await recordMacDaemonJitReady(next, profile.version)
    const startedAt = performance.now()
    const moved = await launch()
    ;({ session } = moved)
    const { pid } = session
    const found: string[] = []
    if (pid === oldPid) {
      found.push('the old daemon still serves')
    }
    if (!commandLine(pid).includes(`terminal-host-move${n}/`) || runtimeOf(pid) !== 'bun-jit') {
      found.push(`daemon is ${commandLine(pid).slice(0, 200)}`)
    }
    if (getLastMacDaemonForkReason() !== null || !launchdService(pid)) {
      found.push(`fork ${getLastMacDaemonForkReason()}`)
    }
    let answered = 0
    for (const shell of shells) {
      try {
        await session.openShell(shell.id)
        const now = await session.shell(shell.id, 'echo $$')
        if (now === shell.pid && isAlive(Number(shell.pid))) {
          answered++
        } else {
          found.push(`${shell.id} was ${shell.pid}, is ${now}`)
        }
      } catch (error) {
        found.push(`${shell.id}: ${String(error).slice(0, 200)}`)
      }
    }
    const answeredMs = Math.round(performance.now() - startedAt)
    await delay(2500)
    const now = Date.now() / 1000
    for (const shell of shells) {
      if (now - (beats(shell.beat).at(-1) ?? 0) > 10) {
        found.push(`${shell.id}: its loop stopped`)
      }
    }
    let left = daemonsHere()
    for (let i = 0; i < 60 && left.length > 1; i++) {
      await delay(500)
      left = daemonsHere()
    }
    if (left.length !== 1) {
      found.push(`${left.length} daemons are left`)
    }
    const gap = Math.max(...shells.map(({ beat }) => longestGap(beats(beat))))
    console.log(
      `[moves] ${JSON.stringify({ count, n, readyMs: moved.readyMs, answeredMs, answered, longestLoopGapS: gap, fallbacks, found })}`
    )
    problems.push(...found.map((text) => `${count} shells, move ${n}: ${text}`))
  }
  report[`moves-${count}`] = problems
  await stop(session)
  check(
    problems.length === 0,
    `${moves} moves keep all ${count} shells: ${problems.slice(0, 5).join('; ')}`
  )
}

export async function moveBunToBun(): Promise<void> {
  const failed: string[] = []
  for (const count of [1, 4, 20]) {
    await moveShells(count, ROUNDS).catch((error: unknown) => {
      console.error(error)
      failed.push(String(error))
    })
  }
  check(failed.length === 0, `every shell survives every move ${failed.join(' | ')}`)
}

/** First starts with a cold disk cache: Node alone, a healthy Bun, and a Bun that hangs before Node takes over. */
export async function countForks(): Promise<void> {
  const kinds = ['node', 'bun', 'hung'] as const
  for (let round = 0; round < ROUNDS; round++) {
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[(round + i) % kinds.length]
      freshProfile(`forks-${kind}`)
      profile.version = JIT_VERSION
      fallbacks.length = 0
      if (kind === 'bun') {
        await prepareCopy('bun-jit')
      } else if (kind === 'hung') {
        await plantBrokenJitCopy('hangs')
      }
      selectRuntime(kind === 'node' ? 'node' : 'bun-jit')
      run('/usr/bin/sudo', ['/usr/sbin/purge'])
      const row: Record<string, unknown> = { round, kind, load: Number(loadavg()[0].toFixed(1)) }
      const startedAt = performance.now()
      try {
        const { session, readyMs } = await launch()
        Object.assign(row, {
          readyMs,
          fork: getLastMacDaemonForkReason(),
          runtime: runtimeOf(session.pid),
          launchd: launchdService(session.pid) !== '',
          fallbacks: [...fallbacks]
        })
        await stop(session)
      } catch (error) {
        row.failed = String(error).slice(0, 300)
        row.failedMs = Math.round(performance.now() - startedAt)
      }
      console.log(`[forks] ${JSON.stringify(row)}`)
      await delay(1000)
      rmSync(profile.userData, { recursive: true, force: true })
    }
  }
}

/** Leaves the terminal running, so its permissions can be asked for again once the app has quit. */
export async function askInTerminal(state: 'launchd' | 'forked' | 'deadline'): Promise<void> {
  const probe = process.env.ORCA_PRIVACY_PROBE ?? ''
  freshProfile(`who-${state}`)
  selectRuntime('node')
  if (state === 'forked') {
    // The helper cannot be copied, as when a slow Mac misses the deadline; the launcher then forks.
    const root = getMacDaemonBundleRoot(profile.userData)
    mkdirSync(dirname(root), { recursive: true, mode: 0o700 })
    writeFileSync(root, '')
  } else {
    await prepareCopy('node')
  }
  let frozen = 0
  if (state === 'deadline') {
    const before = await launch()
    frozen = before.session.pid
    process.kill(frozen, 'SIGSTOP')
    before.session.release()
  }
  const { session } = await launch({ preserveUnresponsiveWork: true })
  const { pid } = session
  check(!frozen || !isAlive(frozen), 'the frozen daemon was replaced')
  await session.openShell('who')
  const during = join(profile.userData, 'during.json')
  const after = join(profile.userData, 'after.json')
  const status = await session.shell('who', `"${probe}" > "${during}"; echo $?`)
  check(status === '0', `the terminal's probe ran (${status})`)
  session.client.notify('write', {
    sessionId: 'who',
    data: `(while kill -0 ${process.pid} 2>/dev/null; do sleep 1; done; sleep 3; "${probe}" > "${after}.part"; mv "${after}.part" "${after}") &\r`
  })
  await delay(1500)
  report.who = {
    state,
    fork: getLastMacDaemonForkReason(),
    daemonPid: pid,
    parent: run('/bin/ps', ['-o', 'ppid=', '-p', String(pid)]),
    launchd: launchdService(pid),
    command: commandLine(pid).slice(0, 400),
    code: codeIdentity(pid),
    during: JSON.parse(readFileSync(during, 'utf8')),
    app: JSON.parse(run(probe, [])),
    after
  }
  session.release()
}
