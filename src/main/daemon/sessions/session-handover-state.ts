import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import type { PtyOwnerBackend } from '../../../shared/terminal/pty/lifecycle/pty-owner-backend'
import { buildFreshShellViewportSequence } from '../../../shared/terminal/viewport/terminal-fresh-shell-viewport'
import { HeadlessEmulator } from '../emulation/headless-emulator'
import type { DaemonLaunchNote } from '../protocol/daemon-launch-note-protocol'
import type { PendingOutputRecord } from '../protocol/daemon-rpc-contract'
import type { RustPtySubprocessMeta } from './session-subprocess-handle'
import type {
  BaseVisibleProjectionSnapshot,
  EmulatorRecreateOptions,
  SuspendedEmulatorCheckpoint
} from './suspended-emulator-checkpoint'

export type SerializedEmulatorCheckpoint = {
  compressedPayloadBase64: string
  uncompressedByteLength: number
  visibleProjection: BaseVisibleProjectionSnapshot
  cols: number
  rows: number
  cwd: string | null
  lastTitle?: string
  partialEscapeTailAnsi: string
  scrollbackLines: number
}

export type OutputPlaneHandoverState = {
  recoverAlternateScreen?: true
  checkpoint: SerializedEmulatorCheckpoint
  outputSequence: number
  streamOpened: boolean
  pendingOutputRecords: PendingOutputRecord[]
  pendingOutputSeq: number
  pendingOutputOverflowed: boolean
  historySeeded?: boolean
  historySeedShellPosition?: string
}

export type HandoverRustPtyRecord = {
  ptyId: number
  pid: number
  ptsName?: string
  hasJob: boolean
  usesSystemConpty: boolean
  shellPath: string
  shellCwd: string
  shellPathEnv?: string
  reportsChildExitStatus: boolean
  startupCommandDeliveredInShellArgs: boolean
  fgPgid?: number
  cell?: PtyCellSize
  utf8CarryBase64?: string
}

export type HandoverSessionRecord = {
  sessionId: string
  incarnationId: string
  terminalHandle?: string
  launchAgent?: TuiAgent
  /** Null for none or an unproven one; older daemons omit it. */
  launchNote?: DaemonLaunchNote | null
  wslDistro?: string
  ownerBackend?: PtyOwnerBackend
  cols: number
  rows: number
  output: OutputPlaneHandoverState
  rustPty: HandoverRustPtyRecord
}

export type OutputPlaneHandoverHydration = {
  recoverAlternateScreen?: true
  checkpoint: SuspendedEmulatorCheckpoint
  outputSequence: number
  streamOpened: boolean
  pendingOutputRecords: PendingOutputRecord[]
  pendingOutputSeq: number
  pendingOutputOverflowed: boolean
  historySeeded?: boolean
  historySeedShellPosition?: string
}

export function serializeSuspendedCheckpoint(
  checkpoint: SuspendedEmulatorCheckpoint
): SerializedEmulatorCheckpoint {
  return {
    compressedPayloadBase64: Buffer.from(checkpoint.compressedPayloadJson).toString('base64'),
    uncompressedByteLength: checkpoint.uncompressedByteLength,
    visibleProjection: checkpoint.visibleProjection,
    cols: checkpoint.cols,
    rows: checkpoint.rows,
    cwd: checkpoint.cwd,
    ...(checkpoint.lastTitle !== undefined ? { lastTitle: checkpoint.lastTitle } : {}),
    partialEscapeTailAnsi: checkpoint.partialEscapeTailAnsi,
    scrollbackLines: checkpoint.scrollbackLines
  }
}

export function deserializeSuspendedCheckpoint(
  serialized: SerializedEmulatorCheckpoint
): SuspendedEmulatorCheckpoint {
  return {
    compressedPayloadJson: Uint8Array.from(
      Buffer.from(serialized.compressedPayloadBase64, 'base64')
    ),
    uncompressedByteLength: serialized.uncompressedByteLength,
    visibleProjection: serialized.visibleProjection,
    cols: serialized.cols,
    rows: serialized.rows,
    cwd: serialized.cwd,
    lastTitle: serialized.lastTitle,
    partialEscapeTailAnsi: serialized.partialEscapeTailAnsi,
    scrollbackLines: serialized.scrollbackLines
  }
}

export function hydrateOutputPlaneHandoverState(
  serialized: OutputPlaneHandoverState
): OutputPlaneHandoverHydration {
  return {
    checkpoint: deserializeSuspendedCheckpoint(serialized.checkpoint),
    recoverAlternateScreen: serialized.recoverAlternateScreen,
    outputSequence: serialized.outputSequence,
    streamOpened: serialized.streamOpened,
    pendingOutputRecords: serialized.pendingOutputRecords,
    pendingOutputSeq: serialized.pendingOutputSeq,
    pendingOutputOverflowed: serialized.pendingOutputOverflowed,
    historySeeded: serialized.historySeeded,
    historySeedShellPosition: serialized.historySeedShellPosition
  }
}

export function createSeededHeadlessEmulator(params: {
  cols: number
  rows: number
  recreateOptions: EmulatorRecreateOptions
  historySeedChunks?: readonly string[]
  historySeedAfterContent?: true
}): {
  emulator: HeadlessEmulator
  historySeeded?: boolean
  historySeedShellPosition?: string
} {
  const emulator = new HeadlessEmulator({
    cols: params.cols,
    rows: params.rows,
    ...params.recreateOptions
  })
  const chunks = params.historySeedChunks
  const legacyPosition = buildFreshShellViewportSequence(params.rows, false)
  const replacePosition = params.historySeedAfterContent && chunks?.at(-1)?.endsWith(legacyPosition)
  let historySeeded: boolean | undefined
  let historySeedShellPosition: string | undefined
  if (chunks) {
    let seeded = true
    for (let i = 0; i < chunks.length && seeded; i += 1) {
      const chunk =
        replacePosition && i === chunks.length - 1
          ? chunks[i].slice(0, -legacyPosition.length)
          : chunks[i]
      seeded = emulator.writeSync(chunk)
    }
    historySeeded = seeded
  }
  if (historySeeded && replacePosition) {
    const position = emulator.freshShellAfterHistorySequence()
    historySeeded = emulator.writeSync(position)
    if (historySeeded) {
      historySeedShellPosition = position
    }
  }
  return { emulator, historySeeded, historySeedShellPosition }
}

export function buildOutputPlaneHandoverState(params: {
  checkpoint: SuspendedEmulatorCheckpoint | null
  outputSequence: number
  streamOpened: boolean
  pendingOutputRecords: readonly PendingOutputRecord[]
  pendingOutputSeq: number
  pendingOutputOverflowed: boolean
  historySeeded?: boolean
  historySeedShellPosition?: string
}): OutputPlaneHandoverState | null {
  if (!params.checkpoint) {
    return null
  }
  return {
    checkpoint: serializeSuspendedCheckpoint(params.checkpoint),
    outputSequence: params.outputSequence,
    streamOpened: params.streamOpened,
    pendingOutputRecords: params.pendingOutputRecords.slice(),
    pendingOutputSeq: params.pendingOutputSeq,
    pendingOutputOverflowed: params.pendingOutputOverflowed,
    ...(params.historySeeded !== undefined ? { historySeeded: params.historySeeded } : {}),
    ...(params.historySeedShellPosition !== undefined
      ? { historySeedShellPosition: params.historySeedShellPosition }
      : {})
  }
}

export function buildHandoverSessionRecord(params: {
  sessionId: string
  incarnationId: string
  terminalHandle: string | null
  launchAgent: TuiAgent | null
  launchNote: DaemonLaunchNote | null
  wslDistro: string | null
  ownerBackend?: PtyOwnerBackend
  recoverAlternateScreen: boolean
  appliedSize: { cols: number; rows: number } | null
  output: OutputPlaneHandoverState
  meta: RustPtySubprocessMeta
}): HandoverSessionRecord {
  const { meta, output } = params
  const fgPgid = meta.getForegroundProcessGroup()
  // Only a different foreground group can demonstrate a return to this shell.
  if (
    params.recoverAlternateScreen &&
    fgPgid &&
    fgPgid > 0 &&
    fgPgid !== meta.pid &&
    output.checkpoint.visibleProjection.modes.alternateScreen &&
    !output.checkpoint.partialEscapeTailAnsi
  ) {
    output.recoverAlternateScreen = true
  }
  const cell = meta.getCellSize?.()
  const carry = meta.getUtf8Carry()
  return {
    sessionId: params.sessionId,
    incarnationId: params.incarnationId,
    ...(params.terminalHandle ? { terminalHandle: params.terminalHandle } : {}),
    ...(params.launchAgent ? { launchAgent: params.launchAgent } : {}),
    launchNote: params.launchNote,
    ...(params.wslDistro ? { wslDistro: params.wslDistro } : {}),
    ...(params.ownerBackend ? { ownerBackend: params.ownerBackend } : {}),
    cols: params.appliedSize?.cols ?? output.checkpoint.cols,
    rows: params.appliedSize?.rows ?? output.checkpoint.rows,
    output,
    rustPty: {
      ptyId: meta.ptyId,
      ...(cell ? { cell } : {}),
      pid: meta.pid,
      ...(meta.ptsName ? { ptsName: meta.ptsName } : {}),
      hasJob: meta.hasJob,
      usesSystemConpty: meta.usesSystemConpty,
      shellPath: meta.shellPath,
      shellCwd: meta.shellCwd,
      ...(meta.shellPathEnv ? { shellPathEnv: meta.shellPathEnv } : {}),
      reportsChildExitStatus: meta.reportsChildExitStatus,
      startupCommandDeliveredInShellArgs: meta.startupCommandDeliveredInShellArgs,
      ...(typeof fgPgid === 'number' && fgPgid > 0 ? { fgPgid } : {}),
      ...(carry.length > 0 ? { utf8CarryBase64: carry.toString('base64') } : {})
    }
  }
}
