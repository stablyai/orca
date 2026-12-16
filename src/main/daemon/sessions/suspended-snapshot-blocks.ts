import type { HeadlessEmulator } from '../emulation/headless-emulator'
import type { HeadlessEmulatorExtraSuspendState } from '../emulation/headless-emulator-suspend-state'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'

const BLOCK_CHARS = 32 * 1024

type AnsiBlock = { compressed: Uint8Array; bytes: number }
type SnapshotAnsi = string | readonly AnsiBlock[]
type SnapshotParts = Omit<TerminalSnapshot, 'scrollbackAnsi' | 'snapshotAnsi'> & {
  scrollbackAnsi: SnapshotAnsi
  snapshotAnsi: SnapshotAnsi
}
type SnapshotPayload = {
  snapshot: SnapshotParts
  extraState?: HeadlessEmulatorExtraSuspendState
}

type JsonBlock = { compressedJson: Uint8Array; uncompressedByteLength: number }
export type CompressedSuspendedSnapshotBlock = JsonBlock | SnapshotPayload

function* appendAnsi(blocks: AnsiBlock[], ansi: string): Generator<void> {
  let start = 0
  while (start < ansi.length) {
    let end = Math.min(start + BLOCK_CHARS, ansi.length)
    const last = ansi.charCodeAt(end - 1)
    if (end < ansi.length && last >= 0xd800 && last <= 0xdbff) {
      end -= 1
    }
    const raw = Buffer.from(ansi.slice(start, end), 'utf8')
    blocks.push({ compressed: lz4CompressBlock(raw), bytes: raw.length })
    start = end
    yield
  }
}

export function* captureSuspendedSnapshot(
  emulator: HeadlessEmulator,
  scrollbackRows: number | undefined,
  incremental: boolean
): Generator<void, SnapshotPayload> {
  const normal: AnsiBlock[] = []
  const snapshot = yield* emulator.getSnapshotSteps(
    scrollbackRows,
    incremental ? (rows) => appendAnsi(normal, rows) : 'sync'
  )
  const extraState = scrollbackRows === undefined ? emulator.captureExtraSuspendState() : undefined
  if (!incremental) {
    return { snapshot, extraState }
  }
  const { scrollbackAnsi, snapshotAnsi, ...metadata } = snapshot
  const alternate: AnsiBlock[] = []
  // The serializer streams normal rows first, even when the final frame is alternate.
  yield* appendAnsi(normal, scrollbackAnsi)
  yield* appendAnsi(metadata.modes.alternateScreen ? alternate : normal, snapshotAnsi)
  return {
    snapshot: {
      ...metadata,
      scrollbackAnsi: metadata.modes.alternateScreen ? normal : [],
      snapshotAnsi: metadata.modes.alternateScreen ? alternate : normal
    },
    extraState
  }
}

export function* decodeAnsi(ansi: SnapshotAnsi): Generator<string> {
  if (typeof ansi === 'string') {
    yield ansi
    return
  }
  for (const block of ansi) {
    const raw = lz4DecompressBlock(block.compressed, block.bytes)
    yield Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
  }
}

export function readSnapshotPayload(block: CompressedSuspendedSnapshotBlock): SnapshotPayload {
  if (!('compressedJson' in block)) {
    return block
  }
  const raw = lz4DecompressBlock(block.compressedJson, block.uncompressedByteLength)
  const parsed: TerminalSnapshot | SnapshotPayload = JSON.parse(
    Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8')
  )
  const payload = 'snapshot' in parsed ? parsed : { snapshot: parsed }
  payload.snapshot.lastTitle ??= undefined
  return payload
}

function* collectAnsi(ansi: SnapshotAnsi): Generator<void, string> {
  if (typeof ansi === 'string') {
    return ansi
  }
  let result = ''
  for (const chunk of decodeAnsi(ansi)) {
    result += chunk
    yield
  }
  return result
}

export function* readSnapshotBlockSteps(
  block: CompressedSuspendedSnapshotBlock
): Generator<void, TerminalSnapshot> {
  const { scrollbackAnsi, snapshotAnsi, ...metadata } = readSnapshotPayload(block).snapshot
  return {
    ...('compressedJson' in block ? metadata : structuredClone(metadata)),
    scrollbackAnsi: yield* collectAnsi(scrollbackAnsi),
    snapshotAnsi: yield* collectAnsi(snapshotAnsi)
  }
}

export function readSnapshotBlock(block: CompressedSuspendedSnapshotBlock): TerminalSnapshot {
  const steps = readSnapshotBlockSteps(block)
  let step = steps.next()
  while (!step.done) {
    step = steps.next()
  }
  return step.value
}

// Daemon handovers retain the existing single LZ4 JSON block on the wire.
export function asJsonBlock(block: CompressedSuspendedSnapshotBlock): JsonBlock {
  if ('compressedJson' in block) {
    return block
  }
  const snapshot =
    typeof block.snapshot.snapshotAnsi === 'string' ? block.snapshot : readSnapshotBlock(block)
  const raw = Buffer.from(
    JSON.stringify(block.extraState ? { snapshot, extraState: block.extraState } : snapshot)
  )
  return { compressedJson: lz4CompressBlock(raw), uncompressedByteLength: raw.length }
}

export function snapshotBlockBytes(block: CompressedSuspendedSnapshotBlock): number {
  if ('compressedJson' in block) {
    return block.compressedJson.byteLength
  }
  let bytes = 0
  for (const ansi of [block.snapshot.scrollbackAnsi, block.snapshot.snapshotAnsi]) {
    if (typeof ansi !== 'string') {
      for (const part of ansi) {
        bytes += part.compressed.byteLength
      }
    }
  }
  return bytes
}
