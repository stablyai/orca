import {
  typstDocument,
  typstDrawing,
  typstRefusal,
  type TypstDrawing,
  type TypstLook
} from './typst-document'
import type { TypstChatColors } from './typst-chat-colors'
import type { TypstWorkerRequest, TypstWorkerResponse } from './typst-worker-protocol'

export type TypstResult = { drawing: TypstDrawing } | { error: string }

const MAX_RESULTS = 80
// One drawing can take several million; the newest is always kept.
const MAX_RESULT_CHARS = 32_000_000
const LOAD_TIMEOUT_MS = 30_000
// Each block's whole allowance, however its compiling and downloads alternate, so one that never
// ends is stopped (with its worker) and the others get their turn.
const ALLOWANCE_MS = { draw: 5_000, download: 30_000 }
// The loaded engine holds well over 100 MB, so it goes once nobody draws.
const IDLE_MS = 60_000
// How long a drawing nobody waits for may hold up others; stopping it reloads the engine.
const UNWATCHED_MS = 1_000

type Job = {
  key: string
  source: string
  colors: TypstChatColors
  viewers: number
  drawn: Promise<TypstResult>
  settle: (result: TypstResult, keep: boolean) => void
}

const results = new Map<string, TypstResult>()
let resultChars = 0
const pending = new Map<string, Job>()
const queue: Job[] = []
let worker: Worker | null = null
let ready = false
let current: { id: number; job: Job } | null = null
let nextId = 0
let left = { ...ALLOWANCE_MS }
let phase: { name: keyof typeof ALLOWANCE_MS; since: number } | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let unwatched: ReturnType<typeof setTimeout> | undefined

const keyOf = (source: string, look: TypstLook): string => `${JSON.stringify(look)}${source}`

function after(ms: number, run: () => void): void {
  clearTimeout(timer)
  timer = setTimeout(run, ms)
}

function enter(name: keyof typeof ALLOWANCE_MS): void {
  const now = performance.now()
  if (phase) {
    left[phase.name] -= now - phase.since
  }
  phase = { name, since: now }
  after(Math.max(0, left[name]), () =>
    name === 'draw'
      ? abandon('it took too long to draw', true)
      : abandon('its packages took too long to download', false)
  )
}

const charsOf = (key: string, result: TypstResult): number =>
  key.length + ('drawing' in result ? result.drawing.src.length : result.error.length)

function remember(key: string, result: TypstResult): void {
  results.set(key, result)
  resultChars += charsOf(key, result)
  for (const [oldest, dropped] of results) {
    if (oldest === key || (results.size <= MAX_RESULTS && resultChars <= MAX_RESULT_CHARS)) {
      return
    }
    results.delete(oldest)
    resultChars -= charsOf(oldest, dropped)
  }
}

function stopWorker(): void {
  clearTimeout(timer)
  worker?.terminate()
  worker = null
  ready = false
}

function finish(result: TypstResult, keep = true): void {
  const job = current?.job
  current = null
  job?.settle(result, keep)
  drawNext()
}

function abandon(error: string, keep: boolean): void {
  stopWorker()
  finish({ error }, keep)
}

/** Stops the drawing under way once its viewers are gone and another block has waited a while. */
function stopUnwatched(): void {
  const job = current?.job
  if (unwatched !== undefined || !job || job.viewers > 0 || queue.length === 0) {
    return
  }
  unwatched = setTimeout(() => {
    unwatched = undefined
    if (ready && current?.job === job && job.viewers === 0 && queue.length > 0) {
      abandon('nobody waits for it', false)
    } else {
      stopUnwatched()
    }
  }, UNWATCHED_MS)
}

function onMessage({ data }: MessageEvent<TypstWorkerResponse>): void {
  if (data.type === 'ready') {
    ready = true
    if (current) {
      enter('draw')
    }
    return
  }
  if (data.type === 'downloading') {
    enter('download')
    return
  }
  if (data.id !== current?.id) {
    return
  }
  if (data.type === 'failed' && (data.passing || !ready)) {
    // The engine or a package did not load, which may pass: the next block starts another.
    abandon(data.message, false)
    return
  }
  finish(
    data.type === 'drawn'
      ? { drawing: typstDrawing(data.svg, data, current.job.colors) }
      : { error: data.message }
  )
}

function startWorker(): Worker {
  const started = new Worker(new URL('./typst.worker.ts', import.meta.url), { type: 'module' })
  started.onmessage = onMessage
  started.onerror = () => abandon('the Typst engine stopped', false)
  return started
}

function drawNext(): void {
  if (current) {
    return
  }
  const job = queue.shift()
  if (!job) {
    after(IDLE_MS, stopWorker)
    return
  }
  nextId += 1
  current = { id: nextId, job }
  worker ??= startWorker()
  left = { ...ALLOWANCE_MS }
  phase = null
  if (ready) {
    enter('draw')
  } else {
    after(LOAD_TIMEOUT_MS, () => abandon('the Typst engine did not load', false))
  }
  worker.postMessage({ id: nextId, source: job.source } satisfies TypstWorkerRequest)
}

export function readTypst(source: string, look: TypstLook): TypstResult | null {
  return results.get(keyOf(source, look)) ?? null
}

/** Draws one block at a time, off the window's thread; the same block is drawn once. `leave` drops
 *  a block nobody waits for any more, so it holds up no other chat's. */
export function drawTypst(
  source: string,
  look: TypstLook
): { drawn: Promise<TypstResult>; leave: () => void } {
  const key = keyOf(source, look)
  const refusal = typstRefusal(source)
  const known = refusal === null ? results.get(key) : { error: refusal }
  if (known) {
    return { drawn: Promise.resolve(known), leave: () => {} }
  }
  const job = pending.get(key) ?? queued(key, source, look)
  job.viewers += 1
  let left = false
  return {
    drawn: job.drawn,
    leave: () => {
      if (left) {
        return
      }
      left = true
      job.viewers -= 1
      const place = queue.indexOf(job)
      if (job.viewers === 0 && place !== -1) {
        queue.splice(place, 1)
        pending.delete(key)
      }
      stopUnwatched()
    }
  }
}

function queued(key: string, source: string, look: TypstLook): Job {
  const { promise, resolve } = Promise.withResolvers<TypstResult>()
  const job: Job = {
    key,
    source: typstDocument(source, look),
    colors: look.colors,
    viewers: 0,
    drawn: promise,
    settle: (result, keep) => {
      pending.delete(key)
      if (keep) {
        remember(key, result)
      }
      resolve(result)
    }
  }
  pending.set(key, job)
  queue.push(job)
  drawNext()
  stopUnwatched()
  return job
}
