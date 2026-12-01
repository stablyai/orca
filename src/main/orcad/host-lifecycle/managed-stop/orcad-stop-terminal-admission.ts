import { TerminalUpdateAdmissionClosedError } from '../../../runtime/terminal/stop/terminal-update-admission'

type OrcadStopTerminalAdmission = {
  holdUntilExit(): void
  admit?: (reattachSessionId: string | undefined) => Promise<{ release: () => void }>
}

// Hold admission until exit so shutdown cannot miss newly created terminals or relayed chats.
let runningTerminalAdmission: OrcadStopTerminalAdmission | null = null
// Shutdown can begin before the runtime binds terminal admission.
let stopBegan = false

export function bindOrcadStopTerminalAdmission(admission: OrcadStopTerminalAdmission): void {
  runningTerminalAdmission = admission
  if (stopBegan) {
    admission.holdUntilExit()
  }
}

export function holdOrcadTerminalAdmissionUntilExit(): void {
  stopBegan = true
  runningTerminalAdmission?.holdUntilExit()
}

/** Fence fresh relayed chat spawns with the runtime's update/stop admission gate. */
export async function admitOrcadProviderRelaySpawn(): Promise<() => void> {
  if (stopBegan) {
    throw new TerminalUpdateAdmissionClosedError()
  }
  if (!runningTerminalAdmission?.admit) {
    return () => {}
  }
  const admitted = await runningTerminalAdmission.admit(undefined)
  return admitted.release
}
