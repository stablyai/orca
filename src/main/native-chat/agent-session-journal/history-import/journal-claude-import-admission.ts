import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'

// Host-wide gates bound retained prepared imports (children, snapshots, payloads) and concurrent SDK/SQL work.
const activeImportGate = new PrioritySemaphore(2)
const preparationGate = new PrioritySemaphore(1)
const installGate = new PrioritySemaphore(1)

async function acquireChecked(gate: PrioritySemaphore, signal?: AbortSignal): Promise<() => void> {
  const release = await gate.acquire(0, signal)
  if (signal?.aborted) {
    release()
    throw signal.reason
  }
  return release
}

export function admitClaudeImportActive(signal?: AbortSignal): Promise<() => void> {
  return acquireChecked(activeImportGate, signal)
}

export function admitClaudeImportPreparation(signal?: AbortSignal): Promise<() => void> {
  return acquireChecked(preparationGate, signal)
}

export function admitClaudeImportInstall(signal?: AbortSignal): Promise<() => void> {
  return acquireChecked(installGate, signal)
}
