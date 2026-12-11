import type { HeadlessEmulator } from '../emulation/headless-emulator'
import {
  tryCaptureSuspendedCheckpoint,
  type EmulatorSuspendDiagnostics,
  type SuspendedEmulatorCheckpoint
} from './suspended-emulator-checkpoint'

export type EmulatorSlotState =
  | { kind: 'resident'; emulator: HeadlessEmulator }
  | { kind: 'suspended'; checkpoint: SuspendedEmulatorCheckpoint }
  | { kind: 'disposed' }

export function exportSlotCheckpoint(state: EmulatorSlotState): SuspendedEmulatorCheckpoint | null {
  return state.kind === 'suspended'
    ? state.checkpoint
    : state.kind === 'resident'
      ? tryCaptureSuspendedCheckpoint(state.emulator)
      : null
}

export function readSlotDiagnostics(state: EmulatorSlotState): EmulatorSuspendDiagnostics {
  const suspendedBytes =
    state.kind === 'suspended' ? state.checkpoint.compressedPayloadJson.byteLength : 0
  return { emulatorState: state.kind, suspendedBytes }
}

export function readSlotCwd(
  state: EmulatorSlotState,
  lastDisposedCwd: string | null
): string | null {
  return state.kind === 'suspended'
    ? state.checkpoint.cwd
    : state.kind === 'resident'
      ? state.emulator.getCwd()
      : lastDisposedCwd
}

export function readSlotPartialEscapeTailAnsi(state: EmulatorSlotState): string {
  return state.kind === 'suspended'
    ? state.checkpoint.partialEscapeTailAnsi
    : state.kind === 'resident'
      ? state.emulator.partialEscapeTailAnsi
      : ''
}

export function readSlotAppliedSize(
  state: EmulatorSlotState
): { cols: number; rows: number } | null {
  return state.kind === 'suspended'
    ? { cols: state.checkpoint.cols, rows: state.checkpoint.rows }
    : state.kind === 'resident'
      ? state.emulator.getAppliedSize()
      : null
}
