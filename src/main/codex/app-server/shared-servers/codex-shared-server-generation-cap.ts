import type { CodexSharedServer } from './codex-shared-server'

/** At most two recovery, stopping, or unproven generations may exist per launch key. */
export const MAX_CODEX_SHARED_SERVER_GENERATIONS = 2

type GenerationCollections = {
  servers: ReadonlyMap<string, readonly CodexSharedServer[]>
  stopping: ReadonlySet<CodexSharedServer>
  unproven: ReadonlySet<CodexSharedServer>
}

export function countCodexSharedServerGenerations(
  collections: GenerationCollections,
  key: string
): number {
  const seen = new Set<CodexSharedServer>()
  for (const server of collections.servers.get(key) ?? []) {
    if (!server.treeSettled && server.retirement.isRecoveryGeneration) {
      seen.add(server)
    }
  }
  for (const server of collections.stopping) {
    if (server.spec.key === key && !server.treeSettled) {
      seen.add(server)
    }
  }
  for (const server of collections.unproven) {
    if (server.spec.key === key && !server.treeSettled) {
      seen.add(server)
    }
  }
  return seen.size
}

/** Cancellable per-launch-key credit wait; woken on settlement, recovery clear, or live start. */
export class CodexSharedServerGenerationCredits {
  private readonly waiters = new Map<string, Set<() => void>>()

  wait(key: string, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
      return Promise.reject(abortError(signal))
    }
    return new Promise<void>((resolve, reject) => {
      const group = this.waiters.get(key) ?? new Set<() => void>()
      this.waiters.set(key, group)
      const cleanup = (): void => {
        group.delete(wake)
        if (group.size === 0 && this.waiters.get(key) === group) {
          this.waiters.delete(key)
        }
        signal?.removeEventListener('abort', onAbort)
      }
      const wake = (): void => {
        cleanup()
        resolve()
      }
      const onAbort = (): void => {
        cleanup()
        reject(abortError(signal))
      }
      group.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  notify(key: string): void {
    const group = this.waiters.get(key)
    if (!group || group.size === 0) {
      return
    }
    const pending = Array.from(group)
    for (const wake of pending) {
      wake()
    }
  }
}

export function abortError(signal?: AbortSignal): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error('codex shared app-server open aborted')
}
