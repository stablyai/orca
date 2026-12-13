import type { PtyIpcSession, PtyIpcSessionOptions } from './session'

// Reinstalling IPC for a new window updates only the window callbacks, not the process options.
export function refreshPtyIpcWindowOptions(
  session: Pick<PtyIpcSession, 'options'>,
  options: PtyIpcSessionOptions | undefined
): void {
  if (!options) {
    return
  }
  const { isRecoveryReloadInFlight, systemPrefersDark } = options
  session.options = {
    ...session.options,
    ...(isRecoveryReloadInFlight ? { isRecoveryReloadInFlight } : {}),
    ...(systemPrefersDark ? { systemPrefersDark } : {})
  }
}
