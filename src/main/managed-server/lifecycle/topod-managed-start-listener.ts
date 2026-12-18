import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { TopodManagedServing } from './topod-managed-serving'

// Kept apart from topod-managed-serving so boot can install it without loading the managed stack.
export type ManagedTopodStartListener = {
  starting: (target: SshTarget) => void
  /** Unverifiable results include the reason and log tail. */
  settled: (target: SshTarget, environmentId: string, serving: TopodManagedServing) => void
}

let startListener: ManagedTopodStartListener | null = null

export function setManagedTopodStartListener(listener: ManagedTopodStartListener | null): void {
  startListener = listener
}

export function getManagedTopodStartListener(): ManagedTopodStartListener | null {
  return startListener
}
