// Compares the Node and JIT launchd daemons under the same terminal load, in alternating pairs.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Session } from './launchd-daemon-session'
import { check, memoryMb, run, runtimeOf, type Runtime } from './macos-process-inspection'
import {
  freshProfile,
  launch,
  prepareCopy,
  profile,
  report,
  selectRuntime,
  stop
} from './launchd-proof-app'

const PAIRS = 6
const REPEATS = 3
const INTERRUPTS = 12
const IDLE_MS = 10 * 60_000
const MB = 1_000_000
const LINES: Record<string, (line: number) => string> = {
  plain: (n) => `${n} the quick brown fox jumps over the lazy dog\r\n`,
  coloured: (n) => `\x1b[3${n % 8}m${n} modified\x1b[0m \x1b[1;32m+${n % 97}\x1b[0m src/main\r\n`,
  redraws: (n) => `\x1b[${(n % 24) + 1};1H\x1b[2K progress ${n} of many steps`
}
const FILES: readonly (readonly [string, number])[] = [
  ['plain', 8],
  ['coloured', 8],
  ['redraws', 8],
  ['plain', 23]
]

type Sample = Record<string, number[]>
type Listener = (sessionId: string, data: string) => void

export function writeInputs(): Map<string, string> {
  const paths = new Map<string, string>()
  for (const [kind, megabytes] of FILES) {
    const parts: string[] = []
    for (let size = 0, line = 0; size < megabytes * MB; line++) {
      const text = LINES[kind](line)
      parts.push(text)
      size += text.length
    }
    const path = join(process.env.RUNNER_TEMP ?? '/tmp', `flood-${kind}-${megabytes}`)
    writeFileSync(path, parts.join(''))
    paths.set(`${kind}${megabytes}MB`, path)
  }
  return paths
}

export function listen(session: Session): { on: (listener: Listener) => void } {
  let current: Listener = () => {}
  session.client.onEvent((event) => {
    if (typeof event !== 'object' || event === null || !('payload' in event)) {
      return
    }
    // The session keeps everything it hears, which would grow by gigabytes here.
    session.output = ''
    const { payload } = event
    if (typeof payload === 'object' && payload !== null && 'data' in payload) {
      current('sessionId' in event ? String(event.sessionId) : '', String(payload.data))
    }
  })
  return { on: (listener) => (current = listener) }
}

/** Sends input and resolves with the time until `marker` comes back in that session. */
export function timeUntil(
  session: Session,
  events: ReturnType<typeof listen>,
  sessionId: string,
  data: string,
  marker: string,
  also: Listener = () => {}
): Promise<number> {
  return new Promise((resolve, reject) => {
    let tail = ''
    const timer = setTimeout(() => reject(new Error(`No ${marker} from ${sessionId}`)), 60_000)
    const startedAt = performance.now()
    events.on((from, text) => {
      also(from, text)
      if (from !== sessionId) {
        return
      }
      const seen = tail + text
      tail = seen.slice(-32)
      if (seen.includes(marker)) {
        clearTimeout(timer)
        resolve(performance.now() - startedAt)
      }
    })
    session.client.notify('write', { sessionId, data })
  })
}

async function typeDuringFlood(
  session: Session,
  events: ReturnType<typeof listen>,
  path: string
): Promise<number[]> {
  const echoes: number[] = []
  let flooding = true
  let waiting: { key: string; since: number } | null = null
  const flood = timeUntil(
    session,
    events,
    'flood',
    `for i in 1 2 3; do cat ${path}; done; printf 'ZZ''END'\r`,
    'ZZEND',
    (from, text) => {
      if (from === 'typing' && waiting && text.includes(waiting.key)) {
        echoes.push(performance.now() - waiting.since)
        waiting = null
      }
    }
  ).finally(() => (flooding = false))
  for (let n = 0; flooding; n++) {
    if (!waiting) {
      waiting = { key: 'abcdefghij'[n % 10], since: performance.now() }
      session.client.notify('write', { sessionId: 'typing', data: waiting.key })
    }
    await delay(20)
  }
  await flood
  session.client.notify('write', { sessionId: 'typing', data: '\r' })
  return echoes
}

async function interruptFlood(
  session: Session,
  events: ReturnType<typeof listen>,
  path: string
): Promise<number> {
  const started = timeUntil(
    session,
    events,
    'flood',
    `sh -c 'trap "printf ZZ\\"\\"INT; exit" INT; printf ZZ""GO; while :; do cat ${path}; done'\r`,
    'ZZGO'
  )
  await started
  await delay(300)
  const stopped = await timeUntil(session, events, 'flood', '\x03', 'ZZINT')
  await delay(200)
  return stopped
}

/** The daemon and everything it started, shells included. */
function treeMb(pid: number): number {
  const rows = run('/bin/ps', ['axo', 'pid=,ppid='])
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const tree = [pid]
  for (let i = 0; i < tree.length; i++) {
    tree.push(...rows.filter(([, parent]) => parent === tree[i]).map(([child]) => child))
  }
  return tree.reduce((sum, each) => sum + memoryMb(each).footprint, 0)
}

async function runLoad(session: Session, inputs: Map<string, string>): Promise<Sample> {
  const sample: Sample = {}
  const events = listen(session)
  await session.openShell('flood')
  await session.openShell('typing')
  await delay(1_000)
  session.client.notify('write', { sessionId: 'typing', data: 'cat\r' })
  await delay(5_000)
  sample.startFootprintMb = [memoryMb(session.pid).footprint]
  sample.startTreeMb = [treeMb(session.pid)]
  sample.quietTypingMs = []
  for (let n = 0; n < 100; n++) {
    const key = 'abcdefghij'[n % 10]
    sample.quietTypingMs.push(await timeUntil(session, events, 'typing', key, key))
    await delay(40)
  }
  for (const [name, path] of inputs) {
    sample[`${name}Ms`] = []
    for (let i = 0; i < REPEATS; i++) {
      sample[`${name}Ms`].push(
        await timeUntil(session, events, 'flood', `cat ${path}; printf 'ZZ''END'\r`, 'ZZEND')
      )
      await delay(300)
    }
  }
  sample.typingMs = await typeDuringFlood(session, events, inputs.get('plain23MB') ?? '')
  sample.interruptMs = []
  for (let i = 0; i < INTERRUPTS; i++) {
    sample.interruptMs.push(await interruptFlood(session, events, inputs.get('plain8MB') ?? ''))
  }
  sample.peakFootprintMb = [memoryMb(session.pid).footprint]
  await delay(20_000)
  sample.quietFootprintMb = [memoryMb(session.pid).footprint]
  sample.quietTreeMb = [treeMb(session.pid)]
  return sample
}

/** Which pages make up each daemon's resident memory, and which of them its footprint leaves out. */
export async function explainMemory(): Promise<void> {
  const inputs = writeInputs()
  for (const runtime of ['node', 'bun-jit'] as const) {
    freshProfile(`memory-${runtime}`)
    selectRuntime(runtime)
    await prepareCopy(runtime)
    const { session } = await launch()
    await runLoad(session, inputs)
    await delay(5 * 60_000)
    const pid = String(session.pid)
    console.log(`[memory] ${runtime} ${JSON.stringify(memoryMb(session.pid))}`)
    for (const [name, args] of [
      ['vmmap', ['-summary', pid]],
      ['footprint', ['-w', pid]]
    ] as const) {
      console.log(
        `[memory] ${runtime} ${name}\n${run('/usr/bin/sudo', [`/usr/bin/${name}`, ...args])}`
      )
    }
    await stop(session)
  }
}

export async function measurePerformance(): Promise<void> {
  const inputs = writeInputs()
  const samples: Record<Runtime, Sample[]> = { node: [], 'bun-jit': [] }
  const idle: { runtime: Runtime; session: Session }[] = []
  for (let pair = 0; pair < PAIRS; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']
    for (const runtime of order) {
      freshProfile(`load-${runtime}`)
      selectRuntime(runtime)
      await prepareCopy(runtime)
      const { session, readyMs } = await launch()
      check(runtimeOf(session.pid) === runtime, `pair ${pair} loads ${runtime}`)
      const sample = { readyMs: [readyMs], ...(await runLoad(session, inputs)) }
      samples[runtime].push(sample)
      console.log(`[load] ${JSON.stringify({ pair, runtime, ...sample })}`)
      if (pair === PAIRS - 1) {
        idle.push({ runtime, session })
      } else {
        await stop(session)
      }
    }
  }
  report.load = samples
  await delay(IDLE_MS)
  report.idle = Object.fromEntries(
    idle.map(({ runtime, session }) => [runtime, memoryMb(session.pid)])
  )
  console.log(`[idle] ${JSON.stringify(report.idle)} ${profile.userData}`)
  for (const { session } of idle) {
    await stop(session)
  }
}
