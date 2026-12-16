import {
  TerminalUpdateAdmissionClosedError,
  type TerminalUpdateAdmission
} from '../../../runtime/terminal/stop/terminal-update-admission'
import type { OrcadManagedStopRequest } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'

let runningTerminalAdmission: TerminalUpdateAdmission | null = null
// Shutdown can begin before the runtime binds terminal admission.
let stopBegan = false

export function bindOrcadStopTerminalAdmission(admission: TerminalUpdateAdmission): void {
  runningTerminalAdmission = admission
  if (stopBegan) {
    admission.holdUntilExit()
  }
}

export function holdOrcadTerminalAdmissionUntilExit(): void {
  stopBegan = true
  runningTerminalAdmission?.holdUntilExit()
}

/** The runtime's bound terminal admission gate; null before the runtime binds it. */
export function getOrcadStopTerminalAdmission(): TerminalUpdateAdmission | null {
  return runningTerminalAdmission
}

export function orcadProviderSpawnAdmission(): (() => Promise<() => void>) | undefined {
  return runningTerminalAdmission || stopBegan ? admitOrcadProviderRelaySpawn : undefined
}

export async function admitOrcadProviderRelaySpawn(): Promise<() => void> {
  if (stopBegan || !runningTerminalAdmission) {
    throw new TerminalUpdateAdmissionClosedError()
  }
  return (await runningTerminalAdmission.admit(undefined)).release
}

/** Use the same incumbent fence for provider work, including turns on a kept child. */
export async function withOrcadChatUpdateAdmission<T>(work: () => Promise<T>): Promise<T> {
  const admit = orcadProviderSpawnAdmission()
  if (!admit) {
    return work()
  }
  const release = await admit()
  try {
    return await work()
  } finally {
    release()
  }
}

export function ownsOrcadStopAdmissionFence(request: OrcadManagedStopRequest): boolean {
  return (
    request.admissionDeadline === undefined ||
    runningTerminalAdmission?.ownsFence(request.transactionId, request.admissionDeadline) === true
  )
}
