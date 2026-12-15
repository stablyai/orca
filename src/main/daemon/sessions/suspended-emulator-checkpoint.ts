import { HeadlessEmulator, type HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import type { HeadlessEmulatorExtraSuspendState } from '../emulation/headless-emulator-suspend-state'
import type { HeadlessTerminalRow } from '../emulation/headless-terminal-rows'
import { projectTerminalVisibleLines } from '../emulation/terminal-screen-projection'
import type { TerminalGridReadOptions } from '../../../shared/terminal/viewport/terminal-line-applied-columns'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../protocol/terminal-snapshot'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'

export const DEFAULT_DAEMON_IDLE_SUSPEND_MS = 60_000
export const EXITED_SESSION_IDLE_SUSPEND_MS = 5_000
export const MAX_IDLE_SUSPEND_MS = 2_147_483_647
// Pre-capture viewport (0) and mobile subscribe (1000) depths so passive snapshots never wake @xterm/headless.
const SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS = [0, 1000] as const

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

type CompressedCheckpointPayload = {
  snapshot: TerminalSnapshot
  trimmedSnapshots?: Partial<Record<number, TerminalSnapshot>>
  visibleRows?: HeadlessTerminalRow[]
  clippedVisibleRows?: HeadlessTerminalRow[]
  extraState?: HeadlessEmulatorExtraSuspendState
}

export type SuspendedEmulatorCheckpoint = {
  readonly compressedPayloadJson: Uint8Array
  readonly uncompressedByteLength: number
  readonly visibleProjection: BaseVisibleProjectionSnapshot
  readonly trimmedScrollbackDepths?: readonly number[]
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

export function captureSuspendedEmulatorCheckpoint(
  emulator: HeadlessEmulator
): SuspendedEmulatorCheckpoint {
  const snapshot = emulator.getSnapshot()
  const visibleProjection: BaseVisibleProjectionSnapshot = {
    cols: snapshot.cols,
    rows: snapshot.rows,
    modes: snapshot.modes,
    cwd: snapshot.cwd,
    lastTitle: snapshot.lastTitle,
    visibleProjection: projectTerminalVisibleLines(emulator, { clipToGrid: true })
  }
  const trimmedSnapshots: Partial<Record<number, TerminalSnapshot>> = {}
  const trimmedScrollbackDepths: number[] = []
  for (const depth of SUSPENDED_TRIMMED_SNAPSHOT_DEPTHS) {
    if (snapshot.scrollbackLines > depth) {
      trimmedSnapshots[depth] = emulator.getSnapshot({ scrollbackRows: depth })
      trimmedScrollbackDepths.push(depth)
    }
  }
  const payload: CompressedCheckpointPayload = {
    snapshot,
    ...(trimmedScrollbackDepths.length > 0 ? { trimmedSnapshots } : {}),
    visibleRows: emulator.getVisibleRows(),
    clippedVisibleRows: emulator.getVisibleRows({ clipToGrid: true }),
    extraState: emulator.captureExtraSuspendState()
  }
  const rawBytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const compressed = lz4CompressBlock(rawBytes)
  return {
    compressedPayloadJson: compressed,
    uncompressedByteLength: rawBytes.byteLength,
    visibleProjection,
    trimmedScrollbackDepths,
    cols: snapshot.cols,
    rows: snapshot.rows,
    cwd: snapshot.cwd,
    lastTitle: snapshot.lastTitle,
    partialEscapeTailAnsi: snapshot.pendingEscapeTailAnsi ?? '',
    scrollbackLines: snapshot.scrollbackLines
  }
}

function decompressCheckpointPayload(
  checkpoint: SuspendedEmulatorCheckpoint
): CompressedCheckpointPayload {
  const rawBytes = lz4DecompressBlock(
    checkpoint.compressedPayloadJson,
    checkpoint.uncompressedByteLength
  )
  const payload: CompressedCheckpointPayload = JSON.parse(
    Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).toString('utf8')
  )
  // Match HeadlessEmulator.getSnapshotMetadata() own-property shape when lastTitle is undefined.
  payload.snapshot.lastTitle = payload.snapshot.lastTitle ?? undefined
  return payload
}

export const decompressSuspendedSnapshot = (
  checkpoint: SuspendedEmulatorCheckpoint
): TerminalSnapshot => decompressCheckpointPayload(checkpoint).snapshot

export const decompressSuspendedVisibleProjection = (
  checkpoint: SuspendedEmulatorCheckpoint
): BaseVisibleProjectionSnapshot => structuredClone(checkpoint.visibleProjection)

export function readSuspendedSnapshot(
  checkpoint: SuspendedEmulatorCheckpoint,
  scrollbackRows?: number
): TerminalSnapshot | null {
  if (scrollbackRows !== undefined && scrollbackRows < checkpoint.scrollbackLines) {
    if (!checkpoint.trimmedScrollbackDepths?.includes(scrollbackRows)) {
      return null
    }
    return tryRead(() => {
      const trimmed = decompressCheckpointPayload(checkpoint).trimmedSnapshots?.[scrollbackRows]
      if (!trimmed) {
        return null
      }
      trimmed.lastTitle = trimmed.lastTitle ?? undefined
      return trimmed
    })
  }
  return tryDecompressSuspendedSnapshot(checkpoint)
}

export const tryReadSuspendedVisibleRows = (
  checkpoint: SuspendedEmulatorCheckpoint,
  options?: TerminalGridReadOptions
): HeadlessTerminalRow[] | null =>
  tryRead(() => {
    const payload = decompressCheckpointPayload(checkpoint)
    return (options?.clipToGrid ? payload.clippedVisibleRows : payload.visibleRows) ?? null
  })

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

export function rehydrateOrFallbackEmulator(
  checkpoint: SuspendedEmulatorCheckpoint,
  recreateOptions: EmulatorRecreateOptions
): { emulator: HeadlessEmulator; recoveredFromFailure: boolean } {
  try {
    return {
      emulator: rehydrateHeadlessEmulatorFromCheckpoint(checkpoint, recreateOptions),
      recoveredFromFailure: false
    }
  } catch {
    return {
      emulator: createFallbackEmulatorFromCheckpoint(checkpoint, recreateOptions),
      recoveredFromFailure: true
    }
  }
}

export function createFallbackEmulatorFromCheckpoint(
  checkpoint: SuspendedEmulatorCheckpoint,
  recreateOptions: EmulatorRecreateOptions
): HeadlessEmulator {
  const emulator = new HeadlessEmulator({
    cols: checkpoint.cols,
    rows: checkpoint.rows,
    scrollback: recreateOptions.scrollback,
    pathFlavor: recreateOptions.pathFlavor,
    remotePosixFileUriAuthority: recreateOptions.remotePosixFileUriAuthority,
    wslDistro: recreateOptions.wslDistro,
    uncHost: recreateOptions.uncHost,
    onQueryReply: recreateOptions.onQueryReply,
    ...(recreateOptions.windowsPty ? { windowsPty: recreateOptions.windowsPty } : {})
  })
  emulator.setCwd(checkpoint.cwd)
  if (checkpoint.lastTitle !== undefined) {
    emulator.setLastTitle(checkpoint.lastTitle)
  }
  recreateOptions.onRehydrated?.(emulator)
  return emulator
}

export function rehydrateHeadlessEmulatorFromCheckpoint(
  checkpoint: SuspendedEmulatorCheckpoint,
  recreateOptions: EmulatorRecreateOptions
): HeadlessEmulator {
  const { snapshot, extraState } = decompressCheckpointPayload(checkpoint)
  const emulator = new HeadlessEmulator({
    cols: snapshot.cols,
    rows: snapshot.rows,
    scrollback: recreateOptions.scrollback,
    pathFlavor: recreateOptions.pathFlavor,
    remotePosixFileUriAuthority: recreateOptions.remotePosixFileUriAuthority,
    wslDistro: recreateOptions.wslDistro,
    uncHost: recreateOptions.uncHost,
    onQueryReply: recreateOptions.onQueryReply,
    ...(recreateOptions.windowsPty ? { windowsPty: recreateOptions.windowsPty } : {})
  })
  const writeRequired = (data: string): void => {
    if (data.length > 0 && !emulator.writeSync(data)) {
      throw new Error('Synchronous checkpoint rehydration is unavailable')
    }
  }
  try {
    writeRequired(snapshot.scrollbackAnsi)
    writeRequired(snapshot.rehydrateSequences)
    writeRequired(snapshot.snapshotAnsi)
    const kittyFlags = snapshot.modes.kittyKeyboardFlags ?? 0
    if (!extraState?.kitty && Number.isInteger(kittyFlags) && kittyFlags > 0) {
      writeRequired(`\x1b[=${kittyFlags};1u`)
    }
    emulator.setCwd(snapshot.cwd)
    if (snapshot.lastTitle !== undefined) {
      emulator.setLastTitle(snapshot.lastTitle)
    }
    // Replaying scrollbackAnsi + snapshotAnsi already re-registers live OSC 8 links in xterm;
    // avoid setRestoredOscLinks() so links shift and clear naturally on subsequent scroll/clear/alt-screen.
    emulator.restoreExtraSuspendState(extraState)
    recreateOptions.onRehydrated?.(emulator)
    return emulator
  } catch (error) {
    emulator.dispose()
    throw error
  }
}
