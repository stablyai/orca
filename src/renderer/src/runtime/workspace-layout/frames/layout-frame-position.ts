// Apply replies wait for their named stream frame, never a timer. Track local main and each paired environment separately because reply positions belong to the issuing main.

import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type Waiter = { seq: number; run: () => void; timer?: ReturnType<typeof setTimeout> }

/** Bounded wait for remote server stream positions so dropped/mismatched frames never wedge tab holds (M1). */
export const REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS = 5_000

type StreamPosition = {
  /** Null while no sequenced stream is open: nothing is coming to wait for. */
  position: number | null
  /** 'none' before the stream opens; 'coming' from then, even before its first frame. */
  stream: 'none' | 'coming' | 'ended'
  /** The publishing process's stream identity: a restarted main counts its positions anew. */
  epoch?: string
  waiters: Waiter[]
}

/** This window's own main's stream. */
export const LOCAL_LAYOUT_STREAM = 'local'

/** Whose positions a target's stream feeds: this window's main's, or one server's. */
export function layoutFramePositionKey(target: RuntimeClientTarget): string {
  return target.kind === 'local' ? LOCAL_LAYOUT_STREAM : target.environmentId
}

const streams = new Map<string, StreamPosition>()

function streamOf(key: string): StreamPosition {
  let entry = streams.get(key)
  if (!entry) {
    entry = { position: null, stream: 'none', waiters: [] }
    streams.set(key, entry)
  }
  return entry
}

function release(entry: StreamPosition, ready: (waiter: Waiter) => boolean): void {
  const due = entry.waiters.filter(ready)
  if (due.length === 0) {
    return
  }
  entry.waiters = entry.waiters.filter((waiter) => !ready(waiter))
  for (const waiter of due) {
    if (waiter.timer !== undefined) {
      clearTimeout(waiter.timer)
    }
    try {
      waiter.run()
    } catch (error) {
      console.warn('[layout-owner] frame waiter threw:', error)
    }
  }
}

const frameWatches = new Set<() => boolean>()

/** Checks `shows` after every applied frame of this window's own main until it returns true; the returned stop ends it early. */
export function watchLayoutFrames(shows: () => boolean): () => void {
  frameWatches.add(shows)
  return () => {
    frameWatches.delete(shows)
  }
}

function runFrameWatches(): void {
  for (const shows of frameWatches) {
    let done = true
    try {
      done = shows()
    } catch (error) {
      console.warn('[layout-owner] frame watch threw:', error)
    }
    if (done) {
      frameWatches.delete(shows)
    }
  }
}

/** A frame came in; `seq` is absent from a host older than frame positions. */
export function noteLayoutFramePosition(
  seq: number | undefined,
  key: string = LOCAL_LAYOUT_STREAM
): void {
  if (key === LOCAL_LAYOUT_STREAM) {
    runFrameWatches()
  }
  if (seq === undefined) {
    return
  }
  const entry = streamOf(key)
  entry.stream = 'coming'
  entry.position = entry.position === null ? seq : Math.max(entry.position, seq)
  const reached = entry.position
  release(entry, (waiter) => waiter.seq <= reached)
}

/** Main restart resets stream positions; waiters for the old stream run now because their frames cannot arrive. */
export function noteLayoutFrameEpoch(
  epoch: string | undefined,
  key: string = LOCAL_LAYOUT_STREAM
): void {
  if (epoch === undefined) {
    return
  }
  const entry = streamOf(key)
  if (entry.epoch !== undefined && entry.epoch !== epoch) {
    entry.position = null
    release(entry, () => true)
  }
  entry.epoch = epoch
}

/** Whether main's frames will come: from when the window opens its stream until it ends. */
export function layoutFramesFlowing(key: string = LOCAL_LAYOUT_STREAM): boolean {
  return streams.get(key)?.stream === 'coming'
}

/** The window opened its stream: replies wait for its frames, even before the first. */
export function beginLayoutFramePositions(key: string = LOCAL_LAYOUT_STREAM): void {
  streamOf(key).stream = 'coming'
}

/** The stream ended: no frame will come, so every waiter runs now. */
export function endLayoutFramePositions(key: string = LOCAL_LAYOUT_STREAM): void {
  const entry = streamOf(key)
  entry.position = null
  entry.stream = 'ended'
  release(entry, () => true)
}

/** Run once the named frame arrives, immediately if already read, unpositioned (older host) or no stream is coming. Open streams wait even before first frame, until it, stream end, or bounded timeout on remote streams. */
export function afterLayoutFrame(
  seq: number | undefined,
  run: () => void,
  key: string = LOCAL_LAYOUT_STREAM,
  timeoutMs: number | undefined = key === LOCAL_LAYOUT_STREAM
    ? undefined
    : REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS
): void {
  const entry = streams.get(key)
  if (
    seq === undefined ||
    entry?.stream !== 'coming' ||
    (entry.position !== null && entry.position >= seq)
  ) {
    run()
    return
  }
  const waiter: Waiter = { seq, run }
  if (timeoutMs !== undefined) {
    waiter.timer = setTimeout(() => {
      release(entry, (candidate) => candidate === waiter)
    }, timeoutMs)
  }
  entry.waiters.push(waiter)
}

export function _resetLayoutFramePositionForTests(): void {
  for (const entry of streams.values()) {
    for (const waiter of entry.waiters) {
      if (waiter.timer !== undefined) {
        clearTimeout(waiter.timer)
      }
    }
  }
  streams.clear()
  frameWatches.clear()
}
