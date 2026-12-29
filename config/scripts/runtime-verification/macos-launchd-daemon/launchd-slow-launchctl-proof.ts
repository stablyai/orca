// What a start does when `launchctl bootstrap` hangs. lab/macd/slow-launchctl.sh stands in for launchctl.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { fallbacks, freshProfile, launch, prepareCopy, profile, selectRuntime, stop } from './launchd-proof-app'
import { launchdService, run, runtimeOf, isAlive } from './macos-process-inspection'

const HOLDS = {
  'never reaches launchd': 'never 0 0',
  'never reaches launchd, first try only': 'never 1 0',
  'reaches launchd, no answer': 'reached 0 0',
  'launchd starts it 1 s after the limit': 'late 1 11',
  'launchd starts it 4 s after the limit': 'late 1 14'
} as const

function daemons(): string[] {
  return run('/bin/ps', ['axww', '-o', 'pid=,args='])
    .split('\n')
    .filter((l) => l.includes(profile.userData) && l.includes('--launch-nonce') && !l.includes('sandbox-exec'))
    .map((l) => l.trim().split(/\s+/)[0])
}


const VERY_LATE = [
  ['node', 'late 1 30', 'node, the fork serves'],
  ['bun-jit', 'late 2 30', 'bun, then node never sent, the fork serves'],
  ['bun-jit', 'late 1 30', 'bun, node under launchd serves']
] as const
const DOMAIN = `gui/${process.getuid?.()}`

/** launchd's own record of this profile's jobs: how often each ran and how it ended. */
function jobs(labels: string[]): string[] {
  return labels.map((label) => {
    let text = ''
    try {
      text = run('/bin/launchctl', ['print', `${DOMAIN}/${label}`])
    } catch {
      // Gone since the list was read.
    }
    return `${label.split('.').slice(-2).join('.')} ${(text.match(/^\t(?:state|runs|pid|last exit code) = .*$/gm) ?? ['gone']).map((l) => l.trim()).join(', ')}`
  })
}

/** launchd starts the job 20 s after the limit, while the fallback already serves a live terminal. */
async function proveVeryLateLaunchd(): Promise<void> {
  for (const [runtime, args, what] of VERY_LATE) {
    for (let round = 0; round < 3; round++) {
      freshProfile(`late-${runtime}-${round}`)
      selectRuntime(runtime)
      await prepareCopy('node')
      if (runtime === 'bun-jit') {
        await prepareCopy('bun-jit')
      }
      fallbacks.length = 0
      const log = join(profile.userData, 'hold.txt')
      const conf = join(process.env.LAB ?? '', 'launchctl.conf')
      writeFileSync(conf, `${args} ${log}\n`)
      const before = new Set(labelsNow())
      const row: Record<string, unknown> = { what, runtime, round }
      const said = (): string[] => {
        try {
          return readFileSync(log, 'utf8').trim().split('\n')
        } catch {
          return []
        }
      }
      try {
        const { session, readyMs } = await launch()
        const pid = session.pid
        Object.assign(row, { readyMs, runsOn: runtimeOf(pid), launchd: launchdService(pid) !== '', forkReason: getLastMacDaemonForkReason(), countedAgainstBun: [...fallbacks] })
        await session.openShell('t')
        const shell = await session.shell('t', 'echo $$')
        row.servedBeforeLate = !said().some((l) => l.startsWith('late bootstrap'))
        const others = new Map<string, number>()
        const until = Date.now() + 60_000
        let lateAt = 0
        while (Date.now() < until && (!lateAt || Date.now() - lateAt < 20_000)) {
          lateAt ||= said().some((l) => l.startsWith('late bootstrap')) ? Date.now() : 0
          if (lateAt && !row.launchdSaysAtOnce && Date.now() - lateAt > 1000) {
            row.launchdSaysAtOnce = jobs(labelsNow().filter((l) => !before.has(l)))
          }
          for (const other of daemons()) {
            if (Number(other) !== pid) {
              others.set(other, (others.get(other) ?? 0) + 1)
            }
          }
          await delay(100)
        }
        row.lateServicesSeen = [...others]
        row.launchdSays = jobs(labelsNow().filter((l) => !before.has(l)))
        row.daemonsAfter = daemons()
        row.servingPid = pid
        row.sameTerminal = isAlive(pid) && (await session.shell('t', 'echo $$')) === shell
        rmSync(conf, { force: true })
        // The app quits and starts again.
        session.release()
        await delay(2000)
        const next = await launch()
        await next.session.openShell('t')
        row.nextStart = {
          readyMs: next.readyMs,
          samePid: next.session.pid === pid,
          sameTerminal: (await next.session.shell('t', 'echo $$')) === shell
        }
        await delay(5000)
        row.daemonsAfterNextStart = daemons()
        row.held = said()
        // "Restart terminals": the serving daemon ends and a new one has to start beside what launchd still holds.
        await stop(next.session)
        const restart: Record<string, unknown> = {}
        row.restart = restart
        const at = performance.now()
        try {
          const again = await launch()
          Object.assign(restart, { readyMs: again.readyMs, runsOn: runtimeOf(again.session.pid), launchd: launchdService(again.session.pid) !== '' })
          await again.session.openShell('r')
          const fresh = await again.session.shell('r', 'echo $$')
          await delay(20_000)
          restart.daemons = daemons().length
          restart.sameTerminal = (await again.session.shell('r', 'echo $$')) === fresh
          restart.launchdSays = jobs(labelsNow().filter((l) => !before.has(l)))
          await stop(again.session)
        } catch (error) {
          restart.error = String(error instanceof Error ? error.message : error).slice(0, 300)
          restart.failedMs = Math.round(performance.now() - at)
          restart.launchdSays = jobs(labelsNow().filter((l) => !before.has(l)))
        }
      } catch (error) {
        row.error = String(error instanceof Error ? error.message : error).slice(0, 300)
        row.held = said()
        row.daemonsAfter ??= daemons()
      }
      console.log(`LATE ${JSON.stringify(row)}`)
      rmSync(conf, { force: true })
      for (const pid of daemons()) {
        process.kill(Number(pid), 'SIGKILL')
      }
      await delay(2000)
      rmSync(profile.userData, { recursive: true, force: true })
    }
  }
}

function labelsNow(): string[] {
  return run('/bin/launchctl', ['list'])
    .split('\n')
    .map((l) => l.trim().split(/\s+/)[2] ?? '')
    .filter((l) => l.startsWith('com.stablyai.orca.terminal.'))
}

export async function proveSlowLaunchctl(): Promise<void> {
  await proveVeryLateLaunchd()
  if (process.env.KEEP !== '1') {
    return
  }
  let n = 0
  for (const [what, args] of Object.entries(HOLDS)) {
    for (const runtime of ['node', 'bun-jit'] as const) {
      for (let round = 0; round < 2; round++) {
        freshProfile(`slow-${n++}`)
        selectRuntime(runtime)
        await prepareCopy('node')
        if (runtime === 'bun-jit') {
          await prepareCopy('bun-jit')
        }
        fallbacks.length = 0
        const log = join(profile.userData, 'hold.txt')
        const conf = join(process.env.LAB ?? '', 'launchctl.conf')
        writeFileSync(conf, `${args} ${log}
`)
        const row: Record<string, unknown> = { what, runtime, round }
        const startedAt = performance.now()
        let session: Awaited<ReturnType<typeof launch>>['session'] | undefined
        try {
          const started = await launch()
          session = started.session
          row.readyMs = started.readyMs
          row.runsOn = runtimeOf(session.pid)
          row.launchd = launchdService(session.pid) !== ''
        } catch (error) {
          row.failedMs = Math.round(performance.now() - startedAt)
          row.error = String(error instanceof Error ? error.message : error).slice(0, 200)
        }
        row.forkReason = getLastMacDaemonForkReason()
        row.countedAgainstBun = [...fallbacks]
        if (session) {
          await session.openShell('t')
          row.terminal = (await session.shell('t', 'echo $((6*7))')) === '42'
        }
        await delay(20_000)
        row.daemons20sLater = daemons().length
        row.sameStillServes = session
          ? isAlive(session.pid) && (await session.shell('t', 'echo $((6*7))')) === '42'
          : null
        rmSync(conf, { force: true })
        try {
          row.held = readFileSync(log, 'utf8').trim().split('\n')
        } catch {
          row.held = []
        }
        console.log(`SLOW ${JSON.stringify(row)}`)
        if (session) {
          await stop(session)
        }
        for (const pid of daemons()) {
          process.kill(Number(pid), 'SIGKILL')
        }
        await delay(2000)
        rmSync(profile.userData, { recursive: true, force: true })
      }
    }
  }
}
