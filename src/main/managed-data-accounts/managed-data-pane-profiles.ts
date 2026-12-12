import {
  applyManagedDataAccountEnvironment,
  type ManagedDataLaunchProfile
} from './launch-environment'

// In memory, like the Codex pane registry: after a relaunch a pane's profile is unknown, never guessed.
const preparedByPtyId = new Map<string, ManagedDataLaunchProfile>()
const launchedByPtyId = new Map<string, ManagedDataLaunchProfile>()

/** Applies the selected profile to a PTY's environment and remembers it until the spawn commits. */
export function applyManagedDataPtyEnvironment(
  ptyId: string,
  ...args: Parameters<typeof applyManagedDataAccountEnvironment>
): void {
  noteManagedDataLaunchProfile(ptyId, applyManagedDataAccountEnvironment(...args))
}

export function noteManagedDataLaunchProfile(
  ptyId: string,
  profile: ManagedDataLaunchProfile | null
): void {
  if (profile) {
    preparedByPtyId.delete(ptyId)
    preparedByPtyId.set(ptyId, profile)
    // A spawn that fails before commit or cleanup leaves its entry; keep only recent ones.
    if (preparedByPtyId.size > 64) {
      preparedByPtyId.delete(preparedByPtyId.keys().next().value!)
    }
  } else {
    preparedByPtyId.delete(ptyId)
  }
}

/** A reattach keeps the process's original environment, so only a new process takes the prepared profile. */
export function commitManagedDataPaneProfile(ptyId: string, isReattach: boolean): void {
  const prepared = preparedByPtyId.get(ptyId)
  preparedByPtyId.delete(ptyId)
  if (prepared && !isReattach) {
    launchedByPtyId.set(ptyId, prepared)
  } else if (!isReattach) {
    launchedByPtyId.delete(ptyId)
  }
}

export function managedDataPaneProfile(ptyId: string): ManagedDataLaunchProfile | undefined {
  return launchedByPtyId.get(ptyId)
}

export function forgetManagedDataPaneProfile(ptyId: string): void {
  preparedByPtyId.delete(ptyId)
  launchedByPtyId.delete(ptyId)
}
