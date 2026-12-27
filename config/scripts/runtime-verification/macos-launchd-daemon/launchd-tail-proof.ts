// The slowest floods of Node, Bun and a second Node daemon, taken in turn on one machine.
import { randomInt } from 'node:crypto'
import { loadavg } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import type { Session } from './launchd-daemon-session'
import { listen, timeUntil, writeInputs } from './launchd-performance-proof'
import { freshProfile, launch, prepareCopy, selectRuntime, stop } from './launchd-proof-app'
import { check, run, runtimeOf } from './macos-process-inspection'

const NAMES = ['node', 'bun', 'node2'] as const
/** The second check draws every order at random, so no daemon always follows the same one. */
const isSecond = process.env.ORCA_PROOF_TAIL === 'coloured'
const REPEATS = isSecond ? 30 : 20
const KINDS = isSecond ? ['coloured8MB'] : ['plain8MB', 'coloured8MB']

function order(turn: number): (typeof NAMES)[number][] {
  if (!isSecond) {
    return NAMES.map((_, i) => NAMES[(turn + i) % NAMES.length])
  }
  const names = [...NAMES]
  for (let i = names.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[names[i], names[j]] = [names[j], names[i]]
  }
  return names
}

/** CPU seconds the process has used, from ps's [[hh:]mm:]ss.cc. */
const cpuSeconds = (pid: number): number =>
  run('/bin/ps', ['-o', 'time=', '-p', String(pid)])
    .split(':')
    .reduce((sum, part) => sum * 60 + Number(part), 0)

export async function measureTail(): Promise<void> {
  const inputs = writeInputs()
  for (let round = 0; round < Number(process.env.ORCA_PROOF_ROUNDS); round++) {
    const daemons = new Map<
      string,
      { session: Session; events: ReturnType<typeof listen>; samples: Record<string, number[][]> }
    >()
    for (const name of order(round)) {
      const runtime = name === 'bun' ? 'bun-jit' : 'node'
      freshProfile(`tail-${name}`)
      selectRuntime(runtime)
      await prepareCopy(runtime)
      const { session } = await launch()
      check(runtimeOf(session.pid) === runtime, `round ${round}: ${name} runs on ${runtime}`)
      const events = listen(session)
      await session.openShell('flood')
      daemons.set(name, { session, events, samples: { plain8MB: [], coloured8MB: [] } })
    }
    await delay(5000)
    for (let repeat = 0; repeat < REPEATS; repeat++) {
      for (const kind of KINDS) {
        for (const [slot, name] of order(round + repeat).entries()) {
          const daemon = daemons.get(name)
          if (!daemon) {
            throw new Error('a daemon is missing')
          }
          const { session, events, samples } = daemon
          const cpu = cpuSeconds(session.pid)
          const ms = await timeUntil(
            session,
            events,
            'flood',
            `cat ${inputs.get(kind)}; printf 'ZZ''END'\r`,
            'ZZEND'
          )
          await delay(250)
          samples[kind].push([
            Math.round(ms),
            Math.round((cpuSeconds(session.pid) - cpu) * 1000),
            Number(loadavg()[0].toFixed(1)),
            slot
          ])
        }
      }
    }
    for (const [name, { session, samples }] of daemons) {
      console.log(`[tail] ${JSON.stringify({ round, name, ...samples })}`)
      await stop(session)
    }
  }
}
