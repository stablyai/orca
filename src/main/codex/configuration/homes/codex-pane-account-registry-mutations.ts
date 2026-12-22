import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  CodexPaneAccountRecord,
  CodexPaneAccountRegistryFile
} from './codex-pane-account-registry-types'

// Bound crash-leaked disk records and pending mutations during file outages.
const MAX_TRACKED_PANES = 2000
const RETRY_DELAYS_MS = [100, 1_000, 5_000, 30_000] as const

type MutationStoreDependencies = {
  read: () => CodexPaneAccountRegistryFile | null
  write: (registry: CodexPaneAccountRegistryFile) => boolean
}

export class CodexPaneAccountRegistryMutations {
  private readonly pending = new Map<string, CodexPaneAccountRecord | null>()
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private retryAttempt = 0
  private needsPersistence = false
  private flushInFlight: Promise<void> | null = null
  private writeEpoch = 0
  private tempSeq = 0
  private hadWriteSinceReset = false

  constructor(private readonly dependencies: MutationStoreDependencies) {}

  record(ptyId: string, record: CodexPaneAccountRecord | null): void {
    this.stage(ptyId, record)
    this.flush()
  }

  private stage(ptyId: string, record: CodexPaneAccountRecord | null): void {
    this.writeEpoch += 1
    this.hadWriteSinceReset = true
    this.pending.delete(ptyId)
    this.pending.set(ptyId, record)
    if (this.pending.size > MAX_TRACKED_PANES) {
      const oldestPtyId = this.pending.keys().next().value
      if (typeof oldestPtyId === 'string') {
        this.pending.delete(oldestPtyId)
        console.warn('[codex-pane-accounts] Dropped oldest pending registry mutation at capacity')
      }
    }
  }

  async pruneRemovedAccount(args: {
    accountId: string
    registryPath: string
    getAuthoritativeRegistry: () => CodexPaneAccountRegistryFile | null
    listLivePtyIds?: (ptyIds: readonly string[]) => Promise<readonly string[] | null>
    onWritten: () => void
  }): Promise<void> {
    await this.waitForFlush()
    const registry = args.getAuthoritativeRegistry()
    if (!registry) {
      return
    }
    const candidateRecords = new Map<string, CodexPaneAccountRecord>()
    for (const ptyId of [...Object.keys(registry.panes), ...this.pending.keys()]) {
      const effective = this.pending.has(ptyId) ? this.pending.get(ptyId) : registry.panes[ptyId]
      if (effective && effective.accountId === args.accountId) {
        candidateRecords.set(ptyId, effective)
      }
    }
    const candidateIds = [...candidateRecords.keys()]
    if (candidateIds.length === 0 || !args.listLivePtyIds) {
      return
    }
    const livePtyIds = await args.listLivePtyIds(candidateIds)
    if (!livePtyIds) {
      return
    }
    await this.waitForFlush()
    const currentRegistry = args.getAuthoritativeRegistry()
    if (!currentRegistry) {
      return
    }
    const liveSet = new Set(livePtyIds)
    let staged = false
    for (const ptyId of candidateIds) {
      if (liveSet.has(ptyId)) {
        continue
      }
      const effective = this.pending.has(ptyId)
        ? this.pending.get(ptyId)
        : currentRegistry.panes[ptyId]
      // Skip if a concurrent spawn/teardown replaced the record observed before listLivePtyIds.
      if (effective !== candidateRecords.get(ptyId)) {
        continue
      }
      if (!(ptyId in currentRegistry.panes)) {
        this.pending.delete(ptyId)
        this.writeEpoch += 1
        if (this.pending.size === 0 && !this.needsPersistence) {
          this.clearRetryState()
        }
      } else {
        this.stage(ptyId, null)
        staged = true
      }
    }
    if (staged) {
      await this.flushAsync(args.registryPath, args.onWritten)
    }
  }

  private async waitForFlush(): Promise<void> {
    while (this.flushInFlight) {
      await this.flushInFlight
    }
  }

  flush(): void {
    if (this.pending.size === 0 && !this.needsPersistence) {
      this.clearRetryState()
      return
    }
    const registry = this.dependencies.read()
    if (!registry) {
      this.scheduleRetry()
      return
    }
    const changed = applyEntries(registry, this.pending)
    this.writeEpoch += 1
    this.hadWriteSinceReset = true
    if ((changed || this.needsPersistence) && !this.dependencies.write(registry)) {
      this.needsPersistence = true
      this.scheduleRetry()
      return
    }
    this.needsPersistence = false
    this.pending.clear()
    this.clearRetryState()
  }

  flushAsync(registryPath: string, onWritten: () => void): Promise<void> {
    if (this.flushInFlight) {
      return this.flushInFlight
    }
    const run = (async () => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (this.pending.size === 0 && !this.needsPersistence) {
          return this.clearRetryState()
        }
        const registry = this.dependencies.read()
        if (!registry) {
          return this.scheduleRetry()
        }
        const epoch = this.writeEpoch
        const snapshot = [...this.pending.entries()]
        const next: CodexPaneAccountRegistryFile = { ...registry, panes: { ...registry.panes } }
        if (applyEntries(next, snapshot) || this.needsPersistence) {
          const tempPath = `${registryPath}.${process.pid}.${++this.tempSeq}.tmp`
          try {
            await mkdir(dirname(registryPath), { recursive: true })
            await writeFile(tempPath, `${JSON.stringify(next)}\n`, {
              encoding: 'utf-8',
              mode: 0o600
            })
            if (this.writeEpoch !== epoch) {
              return void (await rm(tempPath, { force: true }).catch(() => {}))
            }
            await rename(tempPath, registryPath)
          } catch (error) {
            console.warn('[codex-pane-accounts] Failed to persist pane account registry:', error)
            await rm(tempPath, { force: true }).catch(() => {})
            if (this.writeEpoch === epoch) {
              this.needsPersistence = true
              this.scheduleRetry()
            }
            return
          }
          if (this.writeEpoch !== epoch) {
            if (!this.hadWriteSinceReset) {
              return
            }
            this.needsPersistence = true
            continue
          }
          onWritten()
        }
        registry.panes = next.panes
        this.needsPersistence = false
        for (const [ptyId, record] of snapshot) {
          if (this.pending.get(ptyId) === record) {
            this.pending.delete(ptyId)
          }
        }
        if (this.pending.size === 0) {
          this.clearRetryState()
        }
        return
      }
      this.scheduleRetry()
    })().finally(() => {
      if (this.flushInFlight === run) {
        this.flushInFlight = null
      }
    })
    return (this.flushInFlight = run)
  }

  getPendingRegistry(): CodexPaneAccountRegistryFile | null {
    if (this.pending.size === 0) {
      return null
    }
    const registry: CodexPaneAccountRegistryFile = { version: 2, panes: {} }
    for (const [ptyId, record] of this.pending) {
      applyMutation(registry, ptyId, record)
    }
    return registry
  }

  getPendingRecord(ptyId: string): CodexPaneAccountRecord | null | undefined {
    return this.pending.get(ptyId)
  }

  persistReconciliation(registry: CodexPaneAccountRegistryFile, changed: boolean): void {
    if (!changed) {
      return
    }
    this.writeEpoch += 1
    this.hadWriteSinceReset = true
    if (!this.dependencies.write(registry)) {
      this.needsPersistence = true
      this.scheduleRetry()
      return
    }
    this.needsPersistence = false
    this.pending.clear()
    this.clearRetryState()
  }

  reset(): void {
    this.writeEpoch += 1
    this.hadWriteSinceReset = false
    this.flushInFlight = null
    this.needsPersistence = false
    this.pending.clear()
    this.clearRetryState()
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.retryAttempt >= RETRY_DELAYS_MS.length) {
      return
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.flush()
    }, RETRY_DELAYS_MS[this.retryAttempt])
    this.retryAttempt += 1
    this.retryTimer.unref?.()
  }

  private clearRetryState(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.retryAttempt = 0
  }
}

function applyEntries(
  registry: CodexPaneAccountRegistryFile,
  entries: Iterable<[string, CodexPaneAccountRecord | null]>
): boolean {
  let changed = false
  for (const [ptyId, record] of entries) {
    changed = applyMutation(registry, ptyId, record) || changed
  }
  trimRegistry(registry)
  return changed
}

function applyMutation(
  registry: CodexPaneAccountRegistryFile,
  ptyId: string,
  record: CodexPaneAccountRecord | null
): boolean {
  if (!record) {
    if (!(ptyId in registry.panes)) {
      return false
    }
    delete registry.panes[ptyId]
    return true
  }
  const existing = registry.panes[ptyId]
  if (recordsEqual(existing, record)) {
    return false
  }
  registry.panes[ptyId] = record
  return true
}

function recordsEqual(
  left: CodexPaneAccountRecord | undefined,
  right: CodexPaneAccountRecord
): boolean {
  return (
    left?.selectionKey === right.selectionKey &&
    left.accountId === right.accountId &&
    left.homeRoute === right.homeRoute
  )
}

function trimRegistry(registry: CodexPaneAccountRegistryFile): void {
  const trackedPtyIds = Object.keys(registry.panes)
  if (trackedPtyIds.length <= MAX_TRACKED_PANES) {
    return
  }
  for (const staleId of trackedPtyIds.slice(0, trackedPtyIds.length - MAX_TRACKED_PANES)) {
    delete registry.panes[staleId]
  }
}
