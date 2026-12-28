// Compares the Node and JIT launchd daemons under the same terminal load, in alternating pairs.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Session } from './launchd-daemon-session'
import { check, memoryMb, run, runtimeOf, type Runtime } from './macos-process-inspection'
import { freshProfile, launch, prepareCopy, selectRuntime, stop } from './launchd-proof-app'

const PAIRS = Number(process.env.PAIRS || 6)
const REPEATS = 3
const INTERRUPTS = 12
const QUIET_MS = 5 * 60_000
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

/** Its own footprint, the Rust terminal host's, and everything it started together. */
function record(session: Session, sample: Sample, when: string): void {
  const hosts = run('/bin/ps', ['axo', 'pid=,ppid=,comm='])
    .split('\n')
    .map((l) => l.trim().split(/\s+/))
    .filter(
      (l) => Number(l[1]) === session.pid && l.slice(2).join(' ').endsWith('orca-terminal-host')
    )
  sample[`${when}DaemonMb`] = [memoryMb(session.pid).footprint]
  sample[`${when}RustHostMb`] = hosts.map(([pid]) => memoryMb(Number(pid)).footprint)
  sample[`${when}TreeMb`] = [treeMb(session.pid)]
}

async function openTerminals(session: Session): Promise<void> {
  await session.openShell('flood')
  await session.openShell('typing')
}

async function runLoad(
  session: Session,
  inputs: Map<string, string>,
  sample: Sample = {}
): Promise<Sample> {
  const events = listen(session)
  if (Object.keys(sample).length === 0) {
    await openTerminals(session)
    await delay(1_000)
  }
  session.client.notify('write', { sessionId: 'typing', data: 'cat\r' })
  await delay(1_000)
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
  record(session, sample, 'peak')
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

/** For a Mac in use: starts, typing and quiet memory, without floods. */
export async function measureLight(): Promise<void> {
  for (let pair = 0; pair < PAIRS; pair++) {
    const both: { runtime: Runtime; session: Session; sample: Sample }[] = []
    for (const runtime of (pair % 2 === 0
      ? ['node', 'bun-jit']
      : ['bun-jit', 'node']) as Runtime[]) {
      freshProfile(`light-${runtime}`)
      selectRuntime(runtime)
      await prepareCopy(runtime)
      const readyMs: number[] = []
      for (let i = 0; i < 5; i++) {
        const { session, readyMs: ms } = await launch()
        readyMs.push(ms)
        await stop(session)
      }
      const { session } = await launch()
      check(runtimeOf(session.pid) === runtime, `pair ${pair} measures ${runtime}`)
      await openTerminals(session)
      await delay(5_000)
      const sample: Sample = { readyMs, quietTypingMs: [] }
      record(session, sample, 'start')
      const events = listen(session)
      session.client.notify('write', { sessionId: 'typing', data: 'cat\r' })
      await delay(1_000)
      for (let n = 0; n < 200; n++) {
        const key = 'abcdefghij'[n % 10]
        sample.quietTypingMs.push(await timeUntil(session, events, 'typing', key, key))
        await delay(40)
      }
      both.push({ runtime, session, sample })
    }
    await delay(QUIET_MS)
    for (const { runtime, session, sample } of both) {
      record(session, sample, 'quiet5')
      console.log(`[load] ${JSON.stringify({ pair, runtime, ...sample })}`)
      await stop(session)
    }
  }
}

/** One Node and one Bun daemon side by side: quiet together, then loaded one after the other. */
export async function measurePerformance(): Promise<void> {
  const inputs = writeInputs()
  for (let pair = 0; pair < PAIRS; pair++) {
    const order: Runtime[] = pair % 2 === 0 ? ['node', 'bun-jit'] : ['bun-jit', 'node']
    const both: { runtime: Runtime; session: Session; sample: Sample }[] = []
    for (const runtime of order) {
      freshProfile(`load-${runtime}`)
      selectRuntime(runtime)
      await prepareCopy(runtime)
      // The first start pays for checks of a new file; `cold` measures those.
      const first = await launch()
      await stop(first.session)
      const { session, readyMs } = await launch()
      check(runtimeOf(session.pid) === runtime, `pair ${pair} measures ${runtime}`)
      await openTerminals(session)
      await delay(5_000)
      const sample: Sample = { coldReadyMs: [first.readyMs], readyMs: [readyMs] }
      record(session, sample, 'start')
      both.push({ runtime, session, sample })
    }
    await delay(QUIET_MS)
    for (const { session, sample } of both) {
      record(session, sample, 'quiet5')
    }
    for (const { session, sample } of both) {
      await runLoad(session, inputs, sample)
    }
    await delay(QUIET_MS)
    for (const { runtime, session, sample } of both) {
      record(session, sample, 'after5')
      console.log(`[load] ${JSON.stringify({ pair, runtime, ...sample })}`)
      await stop(session)
    }
  }
}
