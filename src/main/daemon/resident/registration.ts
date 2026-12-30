import type { Resident } from './resident'
import type { HeadlessEmulatorOptions } from '../emulation/headless-emulator'
import type {
  EmulatorRecreateOptions,
  SuspendedEmulatorCheckpoint
} from '../sessions/suspended-emulator-checkpoint'

export type { Resident }

type Engine = {
  freshSession(options: HeadlessEmulatorOptions): Resident | null
  resumeFromNativeCheckpoint(
    checkpoint: SuspendedEmulatorCheckpoint,
    options: EmulatorRecreateOptions,
    pendingData?: string
  ): { emulator: Resident; recoveredFromFailure: boolean } | null
}

// Only the isolated demo registers an engine. Regular entry points never load FFI.
let experiment: Engine | undefined
export function register(engine?: Engine) {
  experiment = engine
}

export function freshSession(options: HeadlessEmulatorOptions) {
  return experiment?.freshSession(options) ?? null
}

export function resumeFromNativeCheckpoint(
  checkpoint: SuspendedEmulatorCheckpoint,
  options: EmulatorRecreateOptions,
  pendingData?: string
) {
  return experiment?.resumeFromNativeCheckpoint(checkpoint, options, pendingData) ?? null
}
