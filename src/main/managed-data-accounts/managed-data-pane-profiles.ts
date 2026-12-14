import {
  applyManagedDataAccountEnvironment,
  type ManagedDataLaunchProfile
} from './launch-environment'

// In memory, like the Codex pane registry: after a relaunch a pane's profile is unknown, never guessed.
const preparedByPtyId = new Map<string, ManagedDataLaunchProfile & { at: number }>()
// No spawn prepares for this long; older entries are spawns that failed before commit or cleanup.
const ABANDONED_PREPARE_MS = 10 * 60_000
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
    const now = Date.now()
    preparedByPtyId.delete(ptyId)
    preparedByPtyId.set(ptyId, { ...profile, at: now })
    for (const [id, entry] of preparedByPtyId) {
      if (now - entry.at < ABANDONED_PREPARE_MS && preparedByPtyId.size <= 4096) {
        break
      }
      preparedByPtyId.delete(id)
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
    launchedByPtyId.set(ptyId, {
      provider: prepared.provider,
      accountId: prepared.accountId,
      ...(prepared.shared ? { shared: true } : {})
    })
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
