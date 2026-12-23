import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { OrcadManagedServing } from './orcad-managed-serving'

// Kept apart from orcad-managed-serving so boot can install it without loading the managed stack.
export type ManagedOrcadStartListener = {
  starting: (target: SshTarget) => void
  /** Unverifiable results include the reason and log tail. */
  settled: (target: SshTarget, environmentId: string, serving: OrcadManagedServing) => void
}

let startListener: ManagedOrcadStartListener | null = null

export function setManagedOrcadStartListener(listener: ManagedOrcadStartListener | null): void {
  startListener = listener
}

export function getManagedOrcadStartListener(): ManagedOrcadStartListener | null {
  return startListener
}
