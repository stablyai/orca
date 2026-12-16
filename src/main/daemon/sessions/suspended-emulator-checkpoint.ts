import { extractPartialEscapeTail } from '../../../shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { HeadlessEmulator, type HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import {
  projectTerminalVisibleLines,
  projectTerminalVisibleRows
} from '../emulation/terminal-screen-projection'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../protocol/terminal-snapshot'
import {
  asJsonBlock,
  captureSuspendedSnapshot,
  decodeAnsi,
  readSnapshotBlock,
  readSnapshotPayload,
  type CompressedSuspendedSnapshotBlock,
  type SnapshotParts
} from './suspended-snapshot-blocks'
import {
  captureSuspendedTerminalPreview,
  captureTrimmedSnapshotBlocks,
  nextCoveringSuspendedScrollbackDepth,
  SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS,
  type SuspendedTerminalPreview
} from './suspended-emulator-preview'

export {
  nextCoveringSuspendedScrollbackDepth,
  SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS,
  type CompressedSuspendedSnapshotBlock
}

export const DEFAULT_DAEMON_IDLE_SUSPEND_MS = 60_000
export const EXITED_SESSION_IDLE_SUSPEND_MS = 5_000
export const MAX_IDLE_SUSPEND_MS = 2_147_483_647

export type EmulatorRecreateOptions = Pick<
  HeadlessEmulatorOptions,
  | 'scrollback'
  | 'wslDistro'
  | 'uncHost'
  | 'windowsPty'
  | 'pathFlavor'
  | 'remotePosixFileUriAuthority'
  | 'onQueryReply'
> & {
  onRehydrated?: (emulator: HeadlessEmulator) => void
}

export type BaseVisibleProjectionSnapshot = Omit<
  TerminalVisibleProjectionSnapshot,
  'terminalOwner' | 'outputSequence'
>

export type SuspendedEmulatorCheckpoint = {
  readonly payload: CompressedSuspendedSnapshotBlock
  readonly visibleProjection: BaseVisibleProjectionSnapshot
  readonly preview?: SuspendedTerminalPreview
  readonly trimmedScrollbackDepths?: readonly number[]
  readonly trimmedSnapshotBlocks?: Readonly<Record<number, CompressedSuspendedSnapshotBlock>>
  readonly cols: number
  readonly rows: number
  readonly cwd: string | null
  readonly lastTitle: string | undefined
  readonly partialEscapeTailAnsi: string
  readonly scrollbackLines: number
}

export type EmulatorSuspendDiagnostics = {
  emulatorState: 'resident' | 'suspended' | 'disposed'
  suspendedBytes: number
}

export function normalizeIdleSuspendMs(value: number | null | undefined): number | null {
  if (value === undefined) {
    return resolveDaemonIdleSuspendMs()
  }
  if (value === null || !Number.isFinite(value) || value <= 0) {
    return null
  }
  return Math.min(MAX_IDLE_SUSPEND_MS, Math.floor(value))
}

export function resolveDaemonIdleSuspendMs(
  raw: string | undefined = process.env.ORCA_DAEMON_IDLE_SUSPEND_MS
): number | null {
  if (raw === undefined) {
    return DEFAULT_DAEMON_IDLE_SUSPEND_MS
  }
  const normalized = raw.trim().toLowerCase()
  if (normalized === '' || normalized === 'default') {
    return DEFAULT_DAEMON_IDLE_SUSPEND_MS
  }
  if (normalized === 'off' || normalized === 'false') {
    return null
  }
  const parsed = Number(normalized)
  if (!Number.isInteger(parsed) || parsed < 0) {
    return DEFAULT_DAEMON_IDLE_SUSPEND_MS
  }
  if (parsed === 0) {
    return null
  }
  return Math.min(MAX_IDLE_SUSPEND_MS, parsed)
}

export function projectResidentVisibleProjection(
  emulator: HeadlessEmulator
): BaseVisibleProjectionSnapshot {
  return {
    ...emulator.getSnapshotMetadata(),
    visibleProjection: projectTerminalVisibleLines(emulator, { clipToGrid: true })
  }
}

function checkpointMetadata(
  snapshot: SnapshotParts,
  visibleProjection: BaseVisibleProjectionSnapshot
) {
  return {
    visibleProjection,
    cols: snapshot.cols,
    rows: snapshot.rows,
    cwd: snapshot.cwd,
    lastTitle: snapshot.lastTitle,
    partialEscapeTailAnsi: snapshot.pendingEscapeTailAnsi ?? '',
    scrollbackLines: snapshot.scrollbackLines
  }
}

// Resident handover pauses the PTY. Only idle capture builds the optional read caches.
export function captureSuspendedEmulatorCheckpoint(
  emulator: HeadlessEmulator
): SuspendedEmulatorCheckpoint {
  const snapshot = emulator.getSnapshot()
  return {
    payload: asJsonBlock({ snapshot, extraState: emulator.captureExtraSuspendState() }),
    ...checkpointMetadata(snapshot, projectResidentVisibleProjection(emulator))
  }
}

export function* captureSuspendedCheckpointSteps(
  emulator: HeadlessEmulator
): Generator<void, SuspendedEmulatorCheckpoint> {
  const payload = yield* captureSuspendedSnapshot(emulator)
  yield
  const preview = yield* captureSuspendedTerminalPreview(emulator)
  yield
  const metadata = checkpointMetadata(payload.snapshot, {
    ...emulator.getSnapshotMetadata(),
    visibleProjection: projectTerminalVisibleRows(
      [...(preview.clippedVisibleRows ?? preview.visibleRows)],
      preview.clippedCursorLineContext ?? preview.cursorLineContext
    )
  })
  const trimmed = yield* captureTrimmedSnapshotBlocks(emulator, payload.snapshot)
  yield
  return {
    ...metadata,
    payload,
    preview,
    trimmedScrollbackDepths: trimmed.depths,
    ...(trimmed.blocks ? { trimmedSnapshotBlocks: trimmed.blocks } : {})
  }
}

export const decompressSuspendedSnapshot = (
  checkpoint: SuspendedEmulatorCheckpoint
): TerminalSnapshot => readSnapshotBlock(checkpoint.payload)

export const decompressSuspendedVisibleProjection = (
  checkpoint: SuspendedEmulatorCheckpoint
): BaseVisibleProjectionSnapshot => structuredClone(checkpoint.visibleProjection)

export function suspendedSnapshotBlock(
  checkpoint: SuspendedEmulatorCheckpoint,
  scrollbackRows?: number
): CompressedSuspendedSnapshotBlock | undefined {
  return scrollbackRows !== undefined && scrollbackRows < checkpoint.scrollbackLines
    ? checkpoint.trimmedSnapshotBlocks?.[scrollbackRows]
    : checkpoint.payload
}

export function readSuspendedSnapshot(
  checkpoint: SuspendedEmulatorCheckpoint,
  scrollbackRows?: number
): TerminalSnapshot | null {
  const block = suspendedSnapshotBlock(checkpoint, scrollbackRows)
  return block ? tryRead(() => readSnapshotBlock(block)) : null
}

function tryRead<T>(read: () => T | null): T | null {
  try {
    return read()
  } catch {
    return null
  }
}

export const tryDecompressSuspendedSnapshot = (
  checkpoint: SuspendedEmulatorCheckpoint
): TerminalSnapshot | null => tryRead(() => decompressSuspendedSnapshot(checkpoint))

export const tryDecompressSuspendedVisibleProjection = (
  checkpoint: SuspendedEmulatorCheckpoint
): BaseVisibleProjectionSnapshot | null =>
  tryRead(() => decompressSuspendedVisibleProjection(checkpoint))

export function evaluateCanSuspend(
  canSuspend: () => boolean,
  emulator: HeadlessEmulator
): 'allow' | 'defer' | 'disable' {
  try {
    return canSuspend() && emulator.canSuspendSynchronously ? 'allow' : 'defer'
  } catch {
    return 'disable'
  }
}

export function tryCaptureSuspendedCheckpoint(
  emulator: HeadlessEmulator
): SuspendedEmulatorCheckpoint | null {
  try {
    return captureSuspendedEmulatorCheckpoint(emulator)
  } catch {
    return null
  }
}

export function disposeEmulatorSafely(emulator: HeadlessEmulator): void {
  try {
    emulator.dispose()
  } catch {
    // Best-effort cleanup after checkpoint capture already succeeded.
  }
}

export type RehydratedEmulator = { emulator: HeadlessEmulator; recoveredFromFailure: boolean }

export function* rehydrateEmulatorSteps(
  checkpoint: SuspendedEmulatorCheckpoint,
  recreateOptions: EmulatorRecreateOptions
): Generator<void, RehydratedEmulator | null> {
  const { onRehydrated, ...options } = recreateOptions
  const dims = { cols: checkpoint.cols, rows: checkpoint.rows }
  const emulator = new HeadlessEmulator({ ...options, ...dims })
  let restored = false
  try {
    const { snapshot, extraState } = readSnapshotPayload(checkpoint.payload)
    for (const ansi of [
      snapshot.scrollbackAnsi,
      snapshot.rehydrateSequences,
      snapshot.snapshotAnsi
    ]) {
      for (const chunk of decodeAnsi(ansi)) {
        if (chunk && !emulator.writeSync(chunk)) {
          throw new Error('Synchronous checkpoint rehydration is unavailable')
        }
        yield
      }
    }
    const kittyFlags = snapshot.modes.kittyKeyboardFlags ?? 0
    if (
      !extraState?.kitty &&
      Number.isInteger(kittyFlags) &&
      kittyFlags > 0 &&
      !emulator.writeSync(`\x1b[=${kittyFlags};1u`)
    ) {
      throw new Error('Unable to restore keyboard flags')
    }
    emulator.setCwd(snapshot.cwd)
    if (snapshot.lastTitle !== undefined) {
      emulator.setLastTitle(snapshot.lastTitle)
    }
    // Replay registered live OSC 8 links. Only separately seeded ranges need restoring.
    emulator.restoreExtraSuspendState(extraState)
    // Older handovers can still carry already-executed controls in a split CSI.
    const tail = extractPartialEscapeTail(
      snapshot.pendingEscapeTailAnsi || checkpoint.partialEscapeTailAnsi
    )
    if (tail && !emulator.writeSync(tail)) {
      throw new Error('Unable to restore pending escape sequence')
    }
    onRehydrated?.(emulator)
    restored = true
    return { emulator, recoveredFromFailure: false }
  } catch {
    const fallback = new HeadlessEmulator({ ...options, ...dims })
    fallback.setCwd(checkpoint.cwd)
    if (checkpoint.lastTitle !== undefined) {
      fallback.setLastTitle(checkpoint.lastTitle)
    }
    onRehydrated?.(fallback)
    return { emulator: fallback, recoveredFromFailure: true }
  } finally {
    // Closing a stale generator must also release its unpublished terminal.
    if (!restored) {
      disposeEmulatorSafely(emulator)
    }
  }
}
