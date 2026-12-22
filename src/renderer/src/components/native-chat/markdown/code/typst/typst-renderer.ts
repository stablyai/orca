import { setWithLRU } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import { typstDocument, typstDrawing, type TypstDrawing, type TypstLook } from './typst-document'
import type { TypstWorkerRequest, TypstWorkerResponse } from './typst-worker-protocol'

export type TypstResult = { drawing: TypstDrawing } | { error: string }

const MAX_RESULTS = 80
const LOAD_TIMEOUT_MS = 30_000
// A block that loops or grows without end is stopped with its whole worker.
const DRAW_TIMEOUT_MS = 5_000
// One package's own limit is shorter; this is for a worker that never comes back.
const DOWNLOAD_TIMEOUT_MS = 20_000
// The loaded engine holds well over 100 MB, so it goes once nobody draws.
const IDLE_MS = 60_000
// How long a drawing nobody waits for may hold up others; stopping it reloads the engine.
const UNWATCHED_MS = 1_000

type Job = {
  key: string
  source: string
  dark: boolean
  viewers: number
  drawn: Promise<TypstResult>
  settle: (result: TypstResult, keep: boolean) => void
}

const results = new Map<string, TypstResult>()
const pending = new Map<string, Job>()
const queue: Job[] = []
let worker: Worker | null = null
let ready = false
let current: { id: number; job: Job } | null = null
let nextId = 0
let timer: ReturnType<typeof setTimeout> | undefined
let unwatched: ReturnType<typeof setTimeout> | undefined

const keyOf = (source: string, look: TypstLook): string =>
  `${look.dark ? 'd' : 'l'}${look.widthPx}:${source}`

function after(ms: number, run: () => void): void {
  clearTimeout(timer)
  timer = setTimeout(run, ms)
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
      after(DRAW_TIMEOUT_MS, onDrawTimeout)
    }
    return
  }
  if (data.type === 'downloading') {
    after(DOWNLOAD_TIMEOUT_MS, () => abandon('its packages took too long to download', false))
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
      ? { drawing: typstDrawing(data.svg, data, current.job.dark) }
      : { error: data.message }
  )
}

function onDrawTimeout(): void {
  abandon('it took too long to draw', true)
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
  after(
    ready ? DRAW_TIMEOUT_MS : LOAD_TIMEOUT_MS,
    ready ? onDrawTimeout : () => abandon('the Typst engine did not load', false)
  )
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
  const known = results.get(key)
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
    dark: look.dark,
    viewers: 0,
    drawn: promise,
    settle: (result, keep) => {
      pending.delete(key)
      if (keep) {
        setWithLRU(results, key, result, MAX_RESULTS)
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
