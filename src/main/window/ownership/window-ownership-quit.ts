import { mainProcessState as state } from '../../startup/main-process-state'

export type WindowOwnershipQuitHandler = {
  freezeForQuit(): void
  resumeAfterQuitAborted(): void
}

let backendQuitHandler: WindowOwnershipQuitHandler | null = null

export function setBackendWindowOwnershipQuitHandler(
  handler: WindowOwnershipQuitHandler | null
): void {
  backendQuitHandler = handler
}

export function freezeWindowOwnershipForQuit(): void {
  state.core.runtime?.parts.window.windowOwnership?.freezeForQuit()
  state.store?.markQuitPending?.()
  backendQuitHandler?.freezeForQuit()
}

export function resumeWindowOwnershipAfterQuitAborted(): void {
  state.core.runtime?.parts.window.windowOwnership?.resumeAfterQuitAborted()
  state.store?.resumeAfterQuitAborted?.()
  backendQuitHandler?.resumeAfterQuitAborted()
}
