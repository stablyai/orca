import { mayBeCappedPartialEscapeTail } from '#shared/terminal/protocol/escape/terminal-partial-escape-tail'
import { HeadlessEmulator, type HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import type { HeadlessEmulatorExtraSuspendState } from '../emulation/headless-emulator-suspend-state'
import { projectTerminalVisibleLines } from '../emulation/terminal-screen-projection'
import type {
  TerminalSnapshot,
  TerminalVisibleProjectionSnapshot
} from '../protocol/terminal-snapshot'
import { lz4CompressBlock, lz4DecompressBlock } from './checkpoint-lz4-block'

export const DEFAULT_DAEMON_IDLE_SUSPEND_MS = 60_000
export const EXITED_SESSION_IDLE_SUSPEND_MS = 5_000
export const MAX_IDLE_SUSPEND_MS = 2_147_483_647

export type EmulatorRecreateOptions = Pick<
  HeadlessEmulatorOptions,
  'scrollback' | 'wslDistro' | 'uncHost' | 'windowsPty'
>

export type BaseVisibleProjectionSnapshot = Omit<
  TerminalVisibleProjectionSnapshot,
  'terminalOwner' | 'outputSequence'
>

type CompressedCheckpointPayload = {
  snapshot: TerminalSnapshot
  extraState?: HeadlessEmulatorExtraSuspendState
}

export type SuspendedEmulatorCheckpoint = {
  readonly compressedPayloadJson: Uint8Array
  readonly uncompressedByteLength: number
  readonly visibleProjection: BaseVisibleProjectionSnapshot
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

function canResumeParserTail(tail: string | undefined): boolean {
  if (!tail?.startsWith('\x1b') || mayBeCappedPartialEscapeTail(tail)) {
    return false
  }
  // Joining writes can change how xterm parses a leading CSI control or DEL inside a DCS.
  return (
    !tail.includes('\x7f') &&
    !tail.includes('\ufeff') &&
    !(tail[1] === '[' && tail.charCodeAt(2) < 32)
  )
}

export function captureSuspendedEmulatorCheckpoint(
  emulator: HeadlessEmulator
): SuspendedEmulatorCheckpoint | null {
  if (emulator.hasWriteGap) {
    return null
  }
  const snapshot = emulator.getSnapshot()
  const extraState = emulator.captureExtraSuspendState()
  if (extraState.parserPending && !canResumeParserTail(snapshot.pendingEscapeTailAnsi)) {
    return null
  }
  const visibleProjection: BaseVisibleProjectionSnapshot = {
    cols: snapshot.cols,
    rows: snapshot.rows,
    modes: snapshot.modes,
    cwd: snapshot.cwd,
    lastTitle: snapshot.lastTitle,
    visibleProjection: projectTerminalVisibleLines(emulator, { clipToGrid: true })
  }
  return packCheckpoint(snapshot, extraState, visibleProjection)
}

export function packCheckpoint(
  snapshot: TerminalSnapshot,
  extraState: HeadlessEmulatorExtraSuspendState,
  visibleProjection: BaseVisibleProjectionSnapshot
): SuspendedEmulatorCheckpoint {
  const payload: CompressedCheckpointPayload = { snapshot, extraState }
  const rawBytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const compressed = lz4CompressBlock(rawBytes)
  return {
    compressedPayloadJson: compressed,
    uncompressedByteLength: rawBytes.byteLength,
    visibleProjection,
    cols: snapshot.cols,
    rows: snapshot.rows,
    cwd: snapshot.cwd,
    lastTitle: snapshot.lastTitle,
    partialEscapeTailAnsi: snapshot.pendingEscapeTailAnsi ?? '',
    scrollbackLines: snapshot.scrollbackLines
  }
}

export function decompressCheckpointPayload(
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

export function decompressSuspendedSnapshot(
  checkpoint: SuspendedEmulatorCheckpoint
): TerminalSnapshot {
  return decompressCheckpointPayload(checkpoint).snapshot
}

export function decompressSuspendedVisibleProjection(
  checkpoint: SuspendedEmulatorCheckpoint
): BaseVisibleProjectionSnapshot {
  return structuredClone(checkpoint.visibleProjection)
}

export function readSuspendedSnapshot(
  checkpoint: SuspendedEmulatorCheckpoint,
  scrollbackRows?: number
): TerminalSnapshot | null {
  if (scrollbackRows !== undefined && scrollbackRows < checkpoint.scrollbackLines) {
    return null
  }
  return tryDecompressSuspendedSnapshot(checkpoint)
}

export function tryDecompressSuspendedSnapshot(
  checkpoint: SuspendedEmulatorCheckpoint
): TerminalSnapshot | null {
  try {
    return decompressSuspendedSnapshot(checkpoint)
  } catch {
    return null
  }
}

export function tryDecompressSuspendedVisibleProjection(
  checkpoint: SuspendedEmulatorCheckpoint
): BaseVisibleProjectionSnapshot | null {
  try {
    return decompressSuspendedVisibleProjection(checkpoint)
  } catch {
    return null
  }
}

export function evaluateCanSuspend(
  canSuspend: () => boolean,
  emulator: Pick<HeadlessEmulator, 'canSuspendSynchronously'>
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
    wslDistro: recreateOptions.wslDistro,
    uncHost: recreateOptions.uncHost,
    ...(recreateOptions.windowsPty ? { windowsPty: recreateOptions.windowsPty } : {})
  })
  emulator.setCwd(checkpoint.cwd)
  if (checkpoint.lastTitle !== undefined) {
    emulator.setLastTitle(checkpoint.lastTitle)
  }
  return emulator
}

function resumeParserTail(tail: string): string {
  let pending = '\x1b'
  let inEscape = true
  for (let i = 1; i < tail.length; i += 1) {
    const code = tail.charCodeAt(i)
    if (inEscape && ']PX^_'.includes(tail[i])) {
      return pending + tail.slice(i)
    }
    // C0 already ran on the old host. DEL keeps the same prefix without executing it again.
    pending += code < 32 ? '\x7f' : tail[i]
    if (code >= 32 && code !== 127) {
      inEscape = false
    }
  }
  return pending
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
    wslDistro: recreateOptions.wslDistro,
    uncHost: recreateOptions.uncHost,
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
    // Live handover can split a sequence. A malformed tail might already have printed as text.
    if (extraState?.parserPending && snapshot.pendingEscapeTailAnsi?.startsWith('\x1b')) {
      writeRequired(resumeParserTail(snapshot.pendingEscapeTailAnsi))
    }
    emulator.restoreExtraSuspendState(extraState)
    return emulator
  } catch (error) {
    emulator.dispose()
    throw error
  }
}
