import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../shared/workspace-layout/layout-fallback-counters'
import { isMainLayoutCacheOracleEnabled } from '../../../runtime/terminal/surface/layout-cache-oracle-gate'
import { PROFILE_STATE_SPLIT_DOMAIN_DEPTHS } from '../../profile-state/document-parts/profile-state-document-parts'
import { recordSaveBaselineInPlaceMismatch } from '../../profile-state/writer/profile-state-writer-diagnostics'
import type {
  ProfileStateDomainPatch,
  ProfileStateDomainPatchOperation
} from '../../profile-state/documents/profile-state-domain-patches'
import { isContentPatchedSaveDomain } from '../../profile-save-domains'
import { serializeProfileStateDomainEntry } from './profile-state-authority-writes'
import {
  SlicedBaselineEntryHashSeeder,
  SlicedBaselineIdleAuditor,
  structuralEntryHash,
  type BaselineDomainEntry
} from './workspace-session-save-baseline-entry-hash'
import {
  contentSnapshotSavedNode,
  diffSavedNodes,
  isPlainContainer,
  recordSavedNodeEntryJson,
  snapshotSavedNode,
  type EntryHashDiffState,
  type ReusedContainerVerifyMode,
  type SavedNode
} from './workspace-session-save-baseline-node'

export { isPlainContainer } from './workspace-session-save-baseline-node'

/** Shipped-build periodic key/identity audit cadence on patched saves (~2 ms at 16 MB). */
export const SAVE_BASELINE_AUDIT_EVERY_N_SAVES = 32
/** Idle delay after a committed async write before auditing acknowledged containers in shipped builds. */
export const SAVE_BASELINE_IDLE_AUDIT_MS = 60_000

export type WorkspaceSessionSaveBaselineOptions = {
  /** 'throw' in test and e2e-oracle builds; 'heal' in shipped builds (count, clear, write whole). */
  verifyMode?: 'throw' | 'heal'
  /** Shipped-build audit cadence on patched saves; defaults to SAVE_BASELINE_AUDIT_EVERY_N_SAVES. */
  auditEveryNSaves?: number
}

export type WorkspaceSessionSaveCandidate = {
  domain: string
  epoch: number
  node: SavedNode | undefined
  /** True when the candidate contains leaves that still need off-hot-path entry hashing. */
  hasUnseededLeaves?: boolean
}

export type CachedWorktreeMetaEntry = {
  key: string
  json: string
}

/**
 * The patched domains as the writer last acknowledged them, kept on main so a save sends only the
 * entries that changed since then. Cleared whenever the stored copy can't be assumed.
 */
export class WorkspaceSessionSaveBaseline {
  private epoch = 0
  private skipEntryHashingDepth = 0
  private readonly savesSinceAuditByDomain = new Map<string, number>()
  private readonly seededEntryHashDomains = new Set<string>()
  private verifyMode: 'throw' | 'heal'
  private auditEveryNSaves: number
  private readonly acknowledged = new Map<string, SavedNode>()
  /** Per-row WorktreeMeta JSON memo tied to this baseline lifetime; cleared on clear(). */
  worktreeMetaJsonCache = new WeakMap<object, CachedWorktreeMetaEntry>()

  constructor(options: WorkspaceSessionSaveBaselineOptions = {}) {
    this.verifyMode =
      options.verifyMode ??
      (import.meta.env.MODE === 'test' ||
      (import.meta.env.MODE === 'e2e' && isMainLayoutCacheOracleEnabled())
        ? 'throw'
        : 'heal')
    this.auditEveryNSaves = Math.max(
      1,
      options.auditEveryNSaves ?? SAVE_BASELINE_AUDIT_EVERY_N_SAVES
    )
  }

  /** Override verification mode or cadence (used by Store options in tests). */
  configure(options: WorkspaceSessionSaveBaselineOptions): void {
    if (options.verifyMode !== undefined) {
      this.verifyMode = options.verifyMode
    }
    if (options.auditEveryNSaves !== undefined) {
      this.auditEveryNSaves = Math.max(1, options.auditEveryNSaves)
    }
  }

  get isSelfHealMode(): boolean {
    return this.verifyMode === 'heal'
  }

  get currentEpoch(): number {
    return this.epoch
  }

  /** Run a synchronous capture pass without computing leaf entry hashes (marks domains unseeded). */
  withoutEntryHashing<T>(run: () => T): T {
    this.skipEntryHashingDepth += 1
    try {
      return run()
    } finally {
      this.skipEntryHashingDepth -= 1
    }
  }

  hasAcknowledged(domain: string): boolean {
    return Boolean(this.acknowledged.get(domain)?.keys)
  }

  hasAcknowledgedContainers(): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return false
    }
    for (const node of this.acknowledged.values()) {
      if (node.value !== undefined && node.keys && node.children) {
        return true
      }
    }
    return false
  }

  /** Creates a time-sliced seeder for acknowledged domains whose leaves lack entry hashes. */
  createEntryHashSeeder(): { epoch: number; seeder: SlicedBaselineEntryHashSeeder } | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN || this.verifyMode !== 'heal') {
      return null
    }
    const entries: BaselineDomainEntry[] = []
    for (const [domain, node] of this.acknowledged) {
      if (
        node.value !== undefined &&
        node.keys &&
        node.children &&
        !this.seededEntryHashDomains.has(domain)
      ) {
        entries.push({ domain, node })
      }
    }
    if (entries.length === 0) {
      return null
    }
    return { epoch: this.epoch, seeder: new SlicedBaselineEntryHashSeeder(entries) }
  }

  markEntryHashesSeeded(domains: readonly string[], epoch: number): void {
    if (epoch !== this.epoch) {
      return
    }
    for (const domain of domains) {
      if (this.acknowledged.has(domain)) {
        this.seededEntryHashDomains.add(domain)
      }
    }
  }

  /** Creates a time-sliced idle auditor checking container identity and leaf structural hashes. */
  createIdleAuditor(): { epoch: number; auditor: SlicedBaselineIdleAuditor } | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    const entries: BaselineDomainEntry[] = []
    for (const [domain, node] of this.acknowledged) {
      if (node.value !== undefined && node.keys && node.children) {
        entries.push({ domain, node })
      }
    }
    if (entries.length === 0) {
      return null
    }
    return { epoch: this.epoch, auditor: new SlicedBaselineIdleAuditor(entries) }
  }

  handleIdleAuditMismatches(mismatched: readonly string[], epoch: number): string[] {
    if (epoch !== this.epoch || mismatched.length === 0) {
      return []
    }
    for (const domain of mismatched) {
      recordLayoutFallback('save_baseline.in_place_mismatch')
      recordSaveBaselineInPlaceMismatch(domain, 'idle')
    }
    this.clear()
    return [...mismatched]
  }

  /** Synchronous idle audit (container identity + leaf structural hashes); clears baseline on mismatch. */
  auditAcknowledged(): string[] {
    const session = this.createIdleAuditor()
    if (!session) {
      return []
    }
    const result = session.auditor.runSlice(Infinity)
    return this.handleIdleAuditMismatches(result.mismatchedDomains, session.epoch)
  }

  /** With 'patch', a patch when the writer holds an acknowledged copy; otherwise the caller saves it
   *  whole, and 'whole' only records the candidate. */
  capture(
    domain: string,
    value: unknown,
    mode: 'patch' | 'whole',
    serializeEntry: (
      key: string,
      entryValue: unknown
    ) => string | undefined | null = serializeProfileStateDomainEntry,
    options?: { skipEntryHashing?: boolean }
  ): { patch?: ProfileStateDomainPatch; candidate: WorkspaceSessionSaveCandidate } {
    const depth = PROFILE_STATE_SPLIT_DOMAIN_DEPTHS.get(domain) ?? 0
    const content = isContentPatchedSaveDomain(domain)
    if (content && depth !== 1) {
      throw new Error(`Content-compared save domain must split one level deep: ${domain}`)
    }
    const previous = this.acknowledged.get(domain)
    const shouldRecordEntryJson = Boolean(
      this.verifyMode === 'throw' &&
      import.meta.env.MODE === 'test' &&
      !content &&
      process.env.VITEST
    )
    const reuseUnchanged = ORCA_LAYOUT_OWNER_IS_MAIN
    let verifyReused: ReusedContainerVerifyMode = 'off'
    if (reuseUnchanged && !content && previous?.keys) {
      if (this.verifyMode === 'throw') {
        verifyReused = 'throw'
      } else if (mode === 'patch') {
        const count = (this.savesSinceAuditByDomain.get(domain) ?? 0) + 1
        if (count >= this.auditEveryNSaves) {
          this.savesSinceAuditByDomain.set(domain, 0)
          verifyReused = 'heal'
        } else {
          this.savesSinceAuditByDomain.set(domain, count)
        }
      }
    }
    const healState = verifyReused === 'heal' ? { mismatched: false } : undefined
    const node = !isPlainContainer(value)
      ? undefined
      : content
        ? (contentSnapshotSavedNode(value, serializeEntry) ?? undefined)
        : snapshotSavedNode(
            value,
            depth,
            // In heal mode, whole saves capture fresh so an earlier in-place edit cannot stay pinned.
            this.verifyMode === 'heal' && mode === 'whole' ? undefined : previous,
            reuseUnchanged && !(this.verifyMode === 'heal' && mode === 'whole'),
            verifyReused,
            [],
            healState
          )
    if (healState?.mismatched) {
      recordLayoutFallback('save_baseline.in_place_mismatch')
      recordSaveBaselineInPlaceMismatch(domain, 'save')
      this.clear()
      const freshNode = isPlainContainer(value) ? snapshotSavedNode(value, depth) : undefined
      return {
        candidate: {
          domain,
          epoch: this.epoch,
          node: freshNode,
          hasUnseededLeaves: Boolean(freshNode)
        }
      }
    }
    if (shouldRecordEntryJson && node) {
      recordSavedNodeEntryJson(node)
    }
    if (mode === 'whole' || !node || !previous?.keys) {
      return {
        candidate: {
          domain,
          epoch: this.epoch,
          node,
          hasUnseededLeaves: !content && Boolean(node)
        }
      }
    }
    const operations: ProfileStateDomainPatchOperation[] = []
    const trackEntryHashes = reuseUnchanged && this.verifyMode === 'heal' && !content
    const skipEntryHashing = options?.skipEntryHashing === true || this.skipEntryHashingDepth > 0
    const entryHashState: EntryHashDiffState | undefined =
      trackEntryHashes && !skipEntryHashing
        ? { hashLeaf: structuralEntryHash, hasUnseededContainer: false }
        : undefined
    diffSavedNodes(node, previous, [], operations, entryHashState)
    const candidate: WorkspaceSessionSaveCandidate = {
      domain,
      epoch: this.epoch,
      node,
      hasUnseededLeaves: Boolean(
        trackEntryHashes &&
        (skipEntryHashing ||
          entryHashState?.hasUnseededContainer ||
          !this.seededEntryHashDomains.has(domain))
      )
    }
    return { patch: { domain, operations }, candidate }
  }

  /** Call only after the writer committed every candidate's domain. */
  acknowledge(candidates: readonly WorkspaceSessionSaveCandidate[]): void {
    for (const { domain, epoch, node, hasUnseededLeaves } of candidates) {
      if (epoch !== this.epoch) {
        continue
      }
      if (node) {
        this.acknowledged.set(domain, node)
        if (hasUnseededLeaves) {
          this.seededEntryHashDomains.delete(domain)
        }
      } else {
        this.acknowledged.delete(domain)
        this.seededEntryHashDomains.delete(domain)
      }
    }
  }

  /** After a failed or complete write; an acknowledgement already in flight is dropped too. */
  clear(): void {
    this.acknowledged.clear()
    this.seededEntryHashDomains.clear()
    this.worktreeMetaJsonCache = new WeakMap()
    this.savesSinceAuditByDomain.clear()
    this.epoch += 1
  }
}
