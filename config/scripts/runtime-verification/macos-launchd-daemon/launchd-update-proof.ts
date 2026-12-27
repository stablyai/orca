// SCRATCH: moves live shells between two Bun daemons again and again, as app updates do.
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { daemonJitSelection } from '../../../../src/main/bun-runtime/bun-aot-staged-rollout'
import {
  getMacDaemonBundleRoot,
  macDaemonCopyBundlePath
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { getDaemonRuntimeDir } from '../../../../src/main/daemon/launch/daemon-launch-paths'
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
  prepareCopy,
  profile,
  report,
  stop
} from './launchd-proof-app'
import { startApp } from './launchd-one-strike-proof'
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

/** Earlier rounds with the same number of shells. */
const reported = (key: string): unknown[] => {
  const before = report[key]
  return Array.isArray(before) ? before : []
}
type RunFile = { pid?: number; appVersion?: string }
const runFiles = (): RunFile[] =>
  run('/bin/sh', ['-c', `cat "${getDaemonRuntimeDir()}"/bun-daemon-run-*.json 2>/dev/null; true`])
    .split(/(?<=\})\s*(?=\{)/)
    .filter(Boolean)
    .map((text) => JSON.parse(text))
const markers = (): string =>
  run('/bin/sh', ['-c', `ls "${profile.userData}/runtime/bun-aot-failures" 2>/dev/null; true`])

async function moveShells(count: number, moves: number, from: 'own' | 'published'): Promise<void> {
  freshProfile(`moves-${from}-${count}`)
  profile.version = JIT_VERSION
  await prepareCopy('bun-jit')
  const root = getMacDaemonBundleRoot(profile.userData)
  const first = await findReadyMacDaemonJitCopy(root, JIT_VERSION)
  const kept = join(profile.userData, 'kept-copy')
  run('/bin/cp', ['-cR', first ?? '', kept])
  if (from === 'published') {
    const bundle = macDaemonCopyBundlePath(first ?? '')
    run('/bin/rm', ['-rf', bundle])
    mkdirSync(join(bundle, '..'), { recursive: true })
    run('/bin/cp', ['-cR', process.env.ORCA_PROOF_PUBLISHED_HELPER ?? '', bundle])
    await recordMacDaemonJitReady(first ?? '', JIT_VERSION)
  }
  await startApp(JIT_VERSION)
  let { session } = await launch()
  check(runtimeOf(session.pid) === 'bun-jit', `${count} shells start on Bun`)
  const isPublished = codeIdentity(session.pid).requirement?.includes('6CX3WHS9HZ') === true
  check(isPublished === (from === 'published'), `the first daemon is the ${from} build`)
  check(
    runFiles().length === (from === 'published' ? 0 : 1),
    `the ${from} daemon has ${runFiles().length} run files`
  )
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
    const version = `1.0.${1 + n}`
    const next = join(root, `terminal-host-move${n}`)
    run('/bin/cp', ['-cR', kept, next])
    await recordMacDaemonJitReady(next, version)
    await startApp(version)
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
    if (isAlive(oldPid)) {
      found.push(`the old daemon ${oldPid} still runs`)
    }
    const files = runFiles()
    if (files.length !== 1 || files[0].pid !== pid || files[0].appVersion !== version) {
      found.push(`run files ${JSON.stringify(files)}, wanted pid ${pid} of ${version}`)
    }
    if (markers() || daemonJitSelection() !== 'on') {
      found.push(`marker ${markers()}, switch ${daemonJitSelection()}`)
    }
    const gap = Math.max(...shells.map(({ beat }) => longestGap(beats(beat))))
    console.log(
      `[moves] ${JSON.stringify({ from, count, n, readyMs: moved.readyMs, answeredMs, answered, longestLoopGapS: gap, fallbacks, found })}`
    )
    problems.push(...found.map((text) => `${count} shells, move ${n}: ${text}`))
  }
  report[`moves-${from}-${count}`] = [...reported(`moves-${from}-${count}`), ...problems]
  if (problems.length > 0) {
    console.log(run('/bin/sh', ['-c', `tail -n 150 "${profile.userData}"/logs/*`]))
  }
  if (moves === 0) {
    const { pid } = session
    process.kill(pid, 'SIGKILL')
    session.release()
    await delay(2000)
    await startApp(profile.version)
    const next = await launch()
    check(
      markers() === '' && runtimeOf(next.session.pid) === 'bun-jit',
      `a killed published daemon leaves no marker (${markers()}) and Bun stays on`
    )
    ;({ session } = next)
  }
  if (from === 'own' && count === 1) {
    const { pid } = session
    process.kill(pid, 'SIGKILL')
    session.release()
    await delay(2000)
    await startApp(profile.version)
    const next = await launch()
    check(
      markers().includes('macos-daemon-v4') && runtimeOf(next.session.pid) === 'node',
      `control: a killed daemon leaves a marker (${markers()}) and gives Node`
    )
    ;({ session } = next)
  }
  await stop(session)
  check(
    problems.length === 0,
    `${from}: ${moves} moves keep all ${count} shells: ${problems.slice(0, 5).join('; ')}`
  )
}

export async function moveBunToBun(): Promise<void> {
  const failed: string[] = []
  const tryMoves = (count: number, moves: number, from: 'own' | 'published') =>
    moveShells(count, moves, from).catch((error: unknown) => {
      console.error(error)
      failed.push(String(error))
    })
  for (const count of [1, 4, 20]) {
    await tryMoves(count, ROUNDS, 'own')
    for (let n = 0; n < ROUNDS; n++) {
      await tryMoves(count, 1, 'published')
    }
  }
  await tryMoves(1, 0, 'published')
  check(failed.length === 0, `every shell survives every move ${failed.join(' | ')}`)
}
