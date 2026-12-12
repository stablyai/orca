/**
 * Authority for a compact-drawer action. The prompt is asked without side effects, the action is
 * re-checked, and only then are the discard, the drawer close and the navigation applied together.
 */
export type SettingsActionAuthority = {
  isCurrent: () => boolean
  onAccepted: () => void
  onTokenRetired: (listener: () => void) => () => void
}

/** Asks without side effects; retiring the action closes the prompt as Cancel, so a stale Discard can't clear drafts. */
export async function askUntilRetired(
  authority: SettingsActionAuthority,
  ask: (signal?: AbortSignal) => Promise<boolean>
): Promise<boolean> {
  const controller = new AbortController()
  const stopWatching = authority.onTokenRetired(() => controller.abort())
  try {
    return await ask(controller.signal)
  } finally {
    stopWatching()
  }
}
