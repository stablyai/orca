import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { grantDirAcl } from '../../../windows/windows-directory-acl'
import { isPermissionError } from '../../../filesystem/permission-errors'
import { durableWriteTempPath, writeFileDurableSync } from '../../../filesystem/durable-file-write'
import {
  assertBinding,
  assertStorageScope,
  BINDING_STORE_VERSION,
  bindingAnswersTo,
  MAX_ALIAS_FINGERPRINTS,
  parseBindings,
  readBoundedUtf8File,
  type BrowserRoutePartitionBinding
} from './browser-route-partition-binding-file'

let revision = 0

export function browserRouteBindingRevision(): number {
  return revision
}

const DEFAULT_MAX_BINDINGS = 512
const DEFAULT_MAX_FILE_BYTES = 256 * 1024
const TOUCH_INTERVAL_MS = 24 * 60 * 60 * 1000
const PERSIST_PARTITION_PREFIX = 'persist:'

type BindingState = {
  bindings: Record<string, BrowserRoutePartitionBinding>
}

export class BrowserRoutePartitionBindingStore {
  private batch: BindingState | null = null
  private readonly maxBindings: number
  private readonly maxFileBytes: number
  private readonly isPartitionRetained: (partition: string) => boolean

  constructor(
    private readonly options: {
      filePath: string
      partitionDataRoot?: string
      maxBindings?: number
      maxFileBytes?: number
      /** Without a retention probe, assume every partition is in use to prevent destructive eviction. */
      isPartitionRetained?: (partition: string) => boolean
    }
  ) {
    this.maxBindings = options.maxBindings ?? DEFAULT_MAX_BINDINGS
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
    this.isPartitionRetained = options.isPartitionRetained ?? (() => true)
  }

  /** A synchronous batch either publishes all its bindings together or leaves the store untouched. */
  updateBatch(update: () => void): void {
    const initial = this.load()
    this.batch = initial
    try {
      update()
      const next = this.batch
      this.batch = null
      if (next !== initial) {
        this.persist(next)
      }
    } finally {
      this.batch = null
    }
  }

  get(partition: string): string | null {
    assertBinding(partition, 'a'.repeat(64))
    const state = this.load()
    this.assertMetadataPrecedesPartitionData(partition, state)
    return state.bindings[partition]?.fingerprint ?? null
  }

  listBindings(): ReadonlyMap<string, BrowserRoutePartitionBinding> {
    return new Map(Object.entries(this.load().bindings))
  }

  /** Drops binding metadata for partitions whose Chromium storage was destroyed. */
  remove(partitions: readonly string[]): number {
    const state = this.load()
    const remaining = { ...state.bindings }
    let removed = 0
    for (const partition of partitions) {
      if (remaining[partition] !== undefined) {
        delete remaining[partition]
        removed += 1
      }
    }
    if (removed === 0) {
      return 0
    }
    this.persist({ bindings: remaining })
    return removed
  }

  findPartitionByFingerprint(fingerprint: string): string | null {
    for (const [partition, binding] of Object.entries(this.load().bindings)) {
      if (bindingAnswersTo(binding, fingerprint)) {
        return partition
      }
    }
    return null
  }

  rebind(partition: string, fingerprint: string, storageScope: string, alias?: string): void {
    assertBinding(partition, fingerprint)
    assertStorageScope(storageScope)
    if (alias !== undefined) {
      assertBinding(partition, alias)
    }
    const state = this.load()
    const existing = state.bindings[partition]
    if (existing === undefined) {
      throw new Error('browser_route_partition_binding_invalid')
    }
    const kept = (existing.aliasFingerprints ?? []).filter((entry) => entry !== fingerprint)
    const aliases =
      alias === undefined || alias === fingerprint || kept.includes(alias)
        ? kept
        : [...kept, alias].slice(-MAX_ALIAS_FINGERPRINTS)
    this.persist({
      bindings: {
        ...state.bindings,
        [partition]: {
          fingerprint,
          storageScope,
          lastUsedAt: Date.now(),
          ...(aliases.length > 0 ? { aliasFingerprints: aliases } : {})
        }
      }
    })
  }

  touch(partition: string): void {
    const state = this.load()
    const existing = state.bindings[partition]
    if (existing) {
      this.refreshIfStale(state, partition, existing)
    }
  }

  /** Returns evicted partitions for caller cleanup; retained partitions are never evicted. */
  set(
    partition: string,
    fingerprint: string,
    storageScope: string,
    alias?: string
  ): readonly string[] {
    assertBinding(partition, fingerprint)
    assertStorageScope(storageScope)
    if (alias !== undefined) {
      assertBinding(partition, alias)
    }
    const state = this.load()
    this.assertMetadataPrecedesPartitionData(partition, state)
    const existing = state.bindings[partition]
    if (existing?.fingerprint === fingerprint && existing.storageScope === storageScope) {
      this.refreshIfStale(state, partition, existing)
      return []
    }
    if (existing !== undefined && existing.fingerprint !== fingerprint) {
      throw new Error('browser_route_partition_binding_conflict')
    }
    const bindings = { ...state.bindings }
    const evicted: string[] = []
    while (existing === undefined && Object.keys(bindings).length >= this.maxBindings) {
      const victim = this.leastRecentlyUsedReleasable(bindings)
      if (victim === null) {
        throw new Error('browser_route_partition_binding_capacity')
      }
      delete bindings[victim]
      evicted.push(victim)
    }
    const kept = existing?.aliasFingerprints ?? []
    const aliases =
      alias === undefined || alias === fingerprint || kept.includes(alias)
        ? kept
        : [...kept, alias].slice(-MAX_ALIAS_FINGERPRINTS)
    bindings[partition] = {
      fingerprint,
      storageScope,
      lastUsedAt: Date.now(),
      ...(aliases.length > 0 ? { aliasFingerprints: aliases } : {})
    }
    this.persist({ bindings })
    return evicted
  }

  private refreshIfStale(
    state: BindingState,
    partition: string,
    binding: BrowserRoutePartitionBinding
  ): void {
    const now = Date.now()
    // Coarse recency avoids writing on every page preparation.
    if (now - binding.lastUsedAt < TOUCH_INTERVAL_MS) {
      return
    }
    this.persist({
      bindings: { ...state.bindings, [partition]: { ...binding, lastUsedAt: now } }
    })
  }

  private leastRecentlyUsedReleasable(
    bindings: Record<string, BrowserRoutePartitionBinding>
  ): string | null {
    let victim: string | null = null
    let victimLastUsedAt = Number.POSITIVE_INFINITY
    for (const [partition, binding] of Object.entries(bindings)) {
      if (binding.lastUsedAt < victimLastUsedAt && !this.isPartitionRetained(partition)) {
        victim = partition
        victimLastUsedAt = binding.lastUsedAt
      }
    }
    return victim
  }

  private persist(state: BindingState): void {
    if (this.batch) {
      this.batch = state
      return
    }
    const contents = `${JSON.stringify({ version: BINDING_STORE_VERSION, bindings: state.bindings })}\n`
    if (Buffer.byteLength(contents) > this.maxFileBytes) {
      throw new Error('browser_route_partition_binding_capacity')
    }
    revision += 1
    mkdirSync(dirname(this.options.filePath), { recursive: true })
    this.writeDurably(contents)
  }

  private load(): BindingState {
    if (this.batch) {
      return this.batch
    }
    if (!existsSync(this.options.filePath)) {
      return { bindings: {} }
    }
    try {
      const parsed: unknown = JSON.parse(
        readBoundedUtf8File(this.options.filePath, this.maxFileBytes)
      )
      const bindings = parseBindings(parsed, this.maxBindings)
      if (!bindings) {
        throw new Error('invalid binding state')
      }
      return { bindings }
    } catch {
      throw new Error('browser_route_partition_binding_store_invalid')
    }
  }

  private assertMetadataPrecedesPartitionData(partition: string, state: BindingState): void {
    if (state.bindings[partition] !== undefined || !this.options.partitionDataRoot) {
      return
    }
    const partitionPath = join(
      this.options.partitionDataRoot,
      partition.slice(PERSIST_PARTITION_PREFIX.length)
    )
    try {
      statSync(partitionPath)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) {
        return
      }
      throw new Error('browser_route_partition_binding_store_invalid')
    }
    throw new Error('browser_route_partition_binding_store_invalid')
  }

  private writeDurably(contents: string): void {
    try {
      writeFileDurableSync(
        durableWriteTempPath(this.options.filePath),
        this.options.filePath,
        contents
      )
    } catch (error) {
      if (!isPermissionError(error) || process.platform !== 'win32') {
        throw error
      }
      grantDirAcl(dirname(this.options.filePath))
      writeFileDurableSync(
        durableWriteTempPath(this.options.filePath),
        this.options.filePath,
        contents
      )
    }
  }
}

function hasErrorCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code)
}
