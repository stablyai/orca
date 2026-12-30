import {
  getEnvironmentData,
  isMainThread,
  setEnvironmentData
} from '../worker-threads/worker-threads-api'

/**
 * The synchronous call the main thread is inside right now, in shared memory, so the hang watchdog
 * can name it while main is stuck in the kernel and cannot answer. Fixed size; ASCII only.
 */
const SLOT_KEY = 'orca.main-blocking-call.v1'
const SEQUENCE = 0
const STARTED_AT = 8
const SOURCE = 16
const SOURCE_BYTES = 32
const LABEL = SOURCE + SOURCE_BYTES
const LABEL_BYTES = 224
const SLOT_BYTES = LABEL + LABEL_BYTES

export type MainBlockingCall = { source: string; label: string; startedAt: number }

let slot: { sequence: Int32Array; view: DataView; bytes: Uint8Array } | undefined
let lastSource: string | undefined
let lastLabel: string | undefined
let lastTail: boolean | undefined
/** Only main writes, so a local counter replaces a read-modify-write on shared memory. */
let written = 0

function sharedSlot(): SharedArrayBuffer | undefined {
  const buffer = getEnvironmentData(SLOT_KEY)
  return buffer instanceof SharedArrayBuffer ? buffer : undefined
}

/** Main thread, before spawning the watchdog: workers created afterwards inherit the slot. */
export function ensureMainBlockingCallSlot(): void {
  if (!isMainThread || slot) {
    return
  }
  const buffer = sharedSlot() ?? new SharedArrayBuffer(SLOT_BYTES)
  setEnvironmentData(SLOT_KEY, buffer)
  slot = {
    sequence: new Int32Array(buffer, 0, 1),
    view: new DataView(buffer),
    bytes: new Uint8Array(buffer)
  }
}

// Keeps the tail: a path's last segments and a statement's start both fit once trimmed at read.
function writeText(
  bytes: Uint8Array,
  offset: number,
  size: number,
  text: string,
  tail: boolean
): void {
  const length = Math.min(text.length, size - 1)
  const start = tail ? text.length - length : 0
  for (let index = 0; index < length; index += 1) {
    const code = text.charCodeAt(start + index)
    bytes[offset + index] = code > 0x7e || code < 0x20 ? 0x3f : code
  }
  // Readers stop at the first zero, so the rest of the field may keep an older call's bytes.
  bytes[offset + length] = 0
}

function readText(view: DataView, offset: number, size: number): string {
  let text = ''
  for (let index = 0; index < size; index += 1) {
    const code = view.getUint8(offset + index)
    if (code === 0) {
      break
    }
    text += String.fromCharCode(code)
  }
  return text
}

/** Odd sequence marks a write in progress; the reader retries rather than mix two calls. */
export function mainBlockingCallSlotActive(): boolean {
  return slot !== undefined
}

/** Main thread, once the watchdog is gone: nothing reads the slot, so main stops writing it. */
export function retireMainBlockingCallSlot(): void {
  clearMainBlockingCall()
  slot = undefined
}

/** `tail` keeps a path's end (its file name); statements keep their start. */
export function publishMainBlockingCall(
  source: string,
  label: string,
  startedAt: number,
  tail: boolean
): void {
  if (!slot) {
    return
  }
  const { sequence, view, bytes } = slot
  Atomics.store(sequence, SEQUENCE, ++written)
  view.setFloat64(STARTED_AT, startedAt, true)
  // Statement text is the same string each run, so the common case copies nothing.
  if (source !== lastSource) {
    writeText(bytes, SOURCE, SOURCE_BYTES, source, false)
    lastSource = source
  }
  if (label !== lastLabel || tail !== lastTail) {
    writeText(bytes, LABEL, LABEL_BYTES, label, tail)
    lastLabel = label
    lastTail = tail
  }
  Atomics.store(sequence, SEQUENCE, ++written)
}

export function clearMainBlockingCall(): void {
  if (!slot) {
    return
  }
  // Bracketed like a publish: a Float64 store is not atomic, so a reader must not accept a torn start.
  const { sequence, view } = slot
  Atomics.store(sequence, SEQUENCE, ++written)
  view.setFloat64(STARTED_AT, 0, true)
  Atomics.store(sequence, SEQUENCE, ++written)
}

/** Any thread; null when main is in no annotated call or the slot was never created. */
export function readMainBlockingCall(): MainBlockingCall | null {
  const buffer = sharedSlot()
  if (!buffer) {
    return null
  }
  const sequence = new Int32Array(buffer, 0, 1)
  const view = new DataView(buffer)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const before = Atomics.load(sequence, SEQUENCE)
    if (before % 2 !== 0) {
      continue
    }
    const startedAt = view.getFloat64(STARTED_AT, true)
    const source = readText(view, SOURCE, SOURCE_BYTES)
    const label = readText(view, LABEL, LABEL_BYTES)
    if (Atomics.load(sequence, SEQUENCE) === before) {
      return startedAt > 0 ? { source, label, startedAt } : null
    }
  }
  return null
}
