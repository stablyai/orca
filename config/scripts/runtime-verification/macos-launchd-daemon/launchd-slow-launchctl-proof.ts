// What a start does when `launchctl bootstrap` hangs. lab/macd/hold.c stops the real launchctl from outside.
import { spawn } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getLastMacDaemonForkReason } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-fork-reason'
import { fallbacks, freshProfile, launch, prepareCopy, profile, selectRuntime, stop } from './launchd-proof-app'
import { isAlive, launchdService, run, runtimeOf } from './macos-process-inspection'

const HOLDS = {
  'never reaches launchd': ['14000', '0', '0', '0'],
  'never reaches launchd, first try only': ['14000', '0', '1', '0'],
  'reaches launchd, no answer': ['14000', '8', '0', '0'],
  'launchd starts it 1 s after the limit': ['14000', '0', '1', '11000'],
  'launchd starts it 4 s after the limit': ['14000', '0', '1', '14000']
} as const

function daemons(): string[] {
  return run('/bin/ps', ['axww', '-o', 'pid=,args='])
    .split('\n')
    .filter((l) => l.includes(profile.userData) && l.includes('--launch-nonce') && !l.includes('sandbox-exec'))
    .map((l) => l.trim().split(/\s+/)[0])
}

export async function proveSlowLaunchctl(): Promise<void> {
  let n = 0
  for (const [what, args] of Object.entries(HOLDS)) {
    for (const runtime of ['node', 'bun-jit'] as const) {
      for (let round = 0; round < (process.env.FIXED === '1' ? 3 : 1); round++) {
        freshProfile(`slow-${n++}`)
        selectRuntime(runtime)
        await prepareCopy('node')
        if (runtime === 'bun-jit') {
          await prepareCopy('bun-jit')
        }
        fallbacks.length = 0
        const log = join(profile.userData, 'hold.txt')
        const holder = spawn(join(process.env.LAB ?? '', 'hold'), [args[0], args[1], log, args[2], args[3]], { stdio: 'ignore' })
        await delay(500)
        const row: Record<string, unknown> = { fixed: process.env.FIXED === '1', what, runtime, round }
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
        holder.kill('SIGKILL')
        try {
          row.held = readFileSync(log, 'utf8').trim().split('\n').map((l) => l.replace(/^\d+ /, ''))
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
