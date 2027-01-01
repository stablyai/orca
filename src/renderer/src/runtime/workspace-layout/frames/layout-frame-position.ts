// Apply replies wait for their named stream frame, resyncing from the owner if progress stalls. Track local main and each paired environment separately because reply positions belong to the issuing main.

import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

type Waiter = {
  seq: number
  run: () => void
  timeoutMs?: number
  timer?: ReturnType<typeof setTimeout>
  resynced?: boolean
  /** The server run that sent the reply. */
  runtimeId?: string
}

/** Bounded no-progress wait before resyncing a stalled local layout stream. */
export const LOCAL_LAYOUT_FRAME_WAIT_TIMEOUT_MS = 5_000
/** Bounded wait for remote server stream positions so dropped/mismatched frames never wedge tab holds. */
export const REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS = 5_000

type StreamPosition = {
  /** Null while no sequenced stream is open: nothing is coming to wait for. */
  position: number | null
  /** 'none' before the stream opens; 'coming' from then, even before its first frame. */
  stream: 'none' | 'coming' | 'ended'
  /** The publishing process's stream identity: a restarted main counts its positions anew. */
  epoch?: string
  /** The server run whose frames these are; absent when its frames don't say. */
  runtimeId?: string
  /** Runs whose first frame came, or never will: their replies wait for no new run. */
  settledRuns: Set<string>
  /** Requests a read-only resync from the stream's owner when waiting makes no progress. */
  resync?: () => void
  /** Asks main again for the snapshot it holds. */
  redraw?: () => void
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
    entry = { position: null, stream: 'none', settledRuns: new Set(), waiters: [] }
    streams.set(key, entry)
  }
  return entry
}

/** A restarted server's reply can overtake its first frame; the drawn frames' positions are the old run's. */
function awaitsNewRun(entry: StreamPosition, runtimeId: string | undefined): boolean {
  return (
    runtimeId !== undefined &&
    entry.runtimeId !== undefined &&
    runtimeId !== entry.runtimeId &&
    !entry.settledRuns.has(runtimeId)
  )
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

const frameWatches = new Map<() => boolean, string>()

/** Checks `shows` after every applied frame of the stream (default: this window's own main's) until it returns true; the returned stop ends it early. */
export function watchLayoutFrames(
  shows: () => boolean,
  key: string = LOCAL_LAYOUT_STREAM
): () => void {
  frameWatches.set(shows, key)
  return () => {
    frameWatches.delete(shows)
  }
}

function runFrameWatches(key: string): void {
  for (const [shows, watched] of frameWatches) {
    if (watched !== key) {
      continue
    }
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

function armWaiterTimer(entry: StreamPosition, waiter: Waiter): void {
  if (waiter.timer !== undefined) {
    clearTimeout(waiter.timer)
    waiter.timer = undefined
  }
  if (waiter.timeoutMs === undefined) {
    return
  }
  waiter.timer = setTimeout(() => {
    waiter.timer = undefined
    onWaiterStall(entry, waiter)
  }, waiter.timeoutMs)
}

function onWaiterStall(entry: StreamPosition, waiter: Waiter): void {
  if (!entry.waiters.includes(waiter)) {
    return
  }
  if (entry.resync && !waiter.resynced) {
    for (const pending of entry.waiters) {
      if (pending.resynced && awaitsNewRun(entry, pending.runtimeId)) {
        continue
      }
      pending.resynced = true
      armWaiterTimer(entry, pending)
    }
    try {
      entry.resync()
    } catch (error) {
      console.warn('[layout-owner] layout stream resync threw:', error)
      release(entry, (candidate) => candidate === waiter)
    }
    return
  }
  if (waiter.runtimeId !== undefined) {
    entry.settledRuns.add(waiter.runtimeId)
  }
  release(entry, (candidate) => candidate === waiter)
  if (entry.resync && waiter.resynced) {
    try {
      entry.resync()
    } catch (error) {
      console.warn('[layout-owner] layout stream resync threw:', error)
    }
  }
}

/** A frame came in; `seq` is absent from a host older than frame positions. */
export function noteLayoutFramePosition(
  seq: number | undefined,
  key: string = LOCAL_LAYOUT_STREAM,
  options?: { readonly snapshot?: boolean }
): void {
  if (seq === undefined) {
    runFrameWatches(key)
    return
  }
  const entry = streamOf(key)
  entry.stream = 'coming'
  const progressed = entry.position === null || seq > entry.position
  entry.position = entry.position === null ? seq : Math.max(entry.position, seq)
  const reached = entry.position
  runFrameWatches(key)
  release(
    entry,
    (waiter) =>
      !awaitsNewRun(entry, waiter.runtimeId) &&
      (waiter.seq <= reached || (options?.snapshot === true && waiter.resynced === true))
  )
  if (progressed) {
    for (const waiter of entry.waiters.filter((held) => !awaitsNewRun(entry, held.runtimeId))) {
      waiter.resynced = false
      armWaiterTimer(entry, waiter)
    }
  }
}

/** Main restart resets stream positions; waiters for the old stream run now because their frames cannot arrive. A reply the new run sent waits on. */
export function noteLayoutFrameEpoch(
  epoch: string | undefined,
  key: string = LOCAL_LAYOUT_STREAM,
  runtimeId?: string
): void {
  if (epoch === undefined) {
    return
  }
  const entry = streamOf(key)
  if (entry.epoch !== undefined && entry.epoch !== epoch) {
    entry.position = null
    entry.runtimeId = undefined
    release(
      entry,
      (waiter) =>
        runtimeId === undefined ||
        waiter.runtimeId === undefined ||
        (waiter.runtimeId !== runtimeId && entry.settledRuns.has(waiter.runtimeId))
    )
  }
  entry.epoch = epoch
  if (runtimeId !== undefined) {
    entry.runtimeId = runtimeId
    entry.settledRuns.add(runtimeId)
  }
}

/** Which boot of the stream's main sent the last applied frame; undefined before the first. */
export function appliedLayoutFrameEpoch(key: string): string | undefined {
  const entry = streams.get(key)
  return entry && entry.position !== null ? entry.epoch : undefined
}

/** Whether main's frames will come: from when the window opens its stream until it ends. */
export function layoutFramesFlowing(key: string = LOCAL_LAYOUT_STREAM): boolean {
  return streams.get(key)?.stream === 'coming'
}

/** The window opened its stream: replies wait for its frames, even before the first. */
export function beginLayoutFramePositions(
  key: string = LOCAL_LAYOUT_STREAM,
  onStall?: () => void
): void {
  const entry = streamOf(key)
  entry.stream = 'coming'
  if (onStall !== undefined) {
    entry.resync = onStall
  }
}

export function setLayoutFrameRedraw(key: string, redraw: (() => void) | undefined): void {
  streamOf(key).redraw = redraw
}

/** Draws the stream's workspaces again, with the texts and pages main holds now. */
export function redrawLayoutFrames(key: string): void {
  streams.get(key)?.redraw?.()
}

/** Detach a closing stream's stall-resync hook without clearing a newer stream's hook. */
export function clearLayoutFrameResync(key: string, onStall: () => void): void {
  const entry = streams.get(key)
  if (entry && entry.resync === onStall) {
    entry.resync = undefined
  }
}

/** The stream ended: no frame will come, so every waiter runs now. */
export function endLayoutFramePositions(key: string = LOCAL_LAYOUT_STREAM): void {
  const entry = streamOf(key)
  entry.position = null
  entry.stream = 'ended'
  // Later replies are the restarted main's, so its first frame must be drawn before they run.
  if (key === LOCAL_LAYOUT_STREAM) {
    entry.epoch = undefined
  }
  release(entry, () => true)
}

/** Run once the named frame arrives, immediately if already read, unpositioned (older host) or no stream is coming. Open streams wait until the frame, stream end, or progress-based resync recovery. */
export function afterLayoutFrame(
  seq: number | undefined,
  run: () => void,
  key: string = LOCAL_LAYOUT_STREAM,
  timeoutMs: number | undefined = key === LOCAL_LAYOUT_STREAM
    ? LOCAL_LAYOUT_FRAME_WAIT_TIMEOUT_MS
    : REMOTE_LAYOUT_FRAME_WAIT_TIMEOUT_MS,
  runtimeId?: string
): void {
  const entry = streams.get(key)
  if (
    seq === undefined ||
    entry?.stream !== 'coming' ||
    (entry.position !== null && entry.position >= seq && !awaitsNewRun(entry, runtimeId))
  ) {
    run()
    return
  }
  const waiter: Waiter = { seq, run, timeoutMs, runtimeId }
  entry.waiters.push(waiter)
  armWaiterTimer(entry, waiter)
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
