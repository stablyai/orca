import type { CodexSharedServer } from './codex-shared-server'

/** At most two recovery, stopping, or unproven generations may exist per launch key. */
export const MAX_CODEX_SHARED_SERVER_GENERATIONS = 2

type UnsettledGeneration = {
  readonly spec: { readonly key: string }
  readonly treeSettled: boolean
}

type RecoveryGeneration = UnsettledGeneration & {
  readonly retirement: Pick<CodexSharedServer['retirement'], 'isRecoveryGeneration'>
}

type GenerationCollections = {
  servers: ReadonlyMap<string, readonly RecoveryGeneration[]>
  stopping: Pick<CodexSharedServerGenerationsByKey<UnsettledGeneration>, 'get'>
  unproven: Pick<CodexSharedServerGenerationsByKey<UnsettledGeneration>, 'get'>
}

export class CodexSharedServerGenerationsByKey<
  Server extends UnsettledGeneration
> implements Iterable<Server> {
  private readonly groups = new Map<string, Set<Server>>()

  get(key: string): ReadonlySet<Server> | undefined {
    return this.groups.get(key)
  }

  add(server: Server): void {
    const key = server.spec.key
    const group = this.groups.get(key) ?? new Set<Server>()
    group.add(server)
    this.groups.set(key, group)
  }

  delete(server: Server): void {
    const key = server.spec.key
    const group = this.groups.get(key)
    if (group?.delete(server) && group.size === 0) {
      this.groups.delete(key)
    }
  }

  forEach(visit: (server: Server) => void): void {
    for (const server of this) {
      visit(server)
    }
  }

  *[Symbol.iterator](): IterableIterator<Server> {
    for (const group of this.groups.values()) {
      yield* group
    }
  }
}

export function countCodexSharedServerGenerations(
  collections: GenerationCollections,
  key: string
): number {
  const seen = new Set<UnsettledGeneration>()
  for (const server of collections.servers.get(key) ?? []) {
    if (!server.treeSettled && server.retirement.isRecoveryGeneration) {
      seen.add(server)
    }
  }
  for (const server of collections.stopping.get(key) ?? []) {
    if (!server.treeSettled) {
      seen.add(server)
    }
  }
  for (const server of collections.unproven.get(key) ?? []) {
    if (!server.treeSettled) {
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
