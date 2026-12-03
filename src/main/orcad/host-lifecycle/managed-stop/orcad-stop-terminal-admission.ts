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

/** Closes terminal admission for an install that is deciding; null before the runtime binds it. */
export function leaseOrcadTerminalAdmissionClosed(): {
  release: () => void
  spawnsSettled: (timeoutMs: number) => Promise<boolean>
} | null {
  const admission = runningTerminalAdmission
  return admission
    ? {
        release: admission.acquireCloseLease(),
        spawnsSettled: (timeoutMs) => admission.waitForSpawnsToSettle(timeoutMs)
      }
    : null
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

export function ownsOrcadStopAdmissionFence(request: OrcadManagedStopRequest): boolean {
  return (
    request.admissionDeadline === undefined ||
    runningTerminalAdmission?.ownsFence(request.transactionId, request.admissionDeadline) === true
  )
}
