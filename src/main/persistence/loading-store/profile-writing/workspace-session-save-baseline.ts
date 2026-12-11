import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { isMainLayoutCacheOracleEnabled } from '../../../runtime/terminal/surface/layout-cache-oracle-gate'
import { PROFILE_STATE_SPLIT_DOMAIN_DEPTHS } from '../../profile-state/document-parts/profile-state-document-parts'
import type {
  ProfileStateDomainPatch,
  ProfileStateDomainPatchOperation
} from '../../profile-state/documents/profile-state-domain-patches'
import { isContentPatchedSaveDomain } from '../../profile-save-domains'
import { serializeProfileStateDomainEntry } from './profile-state-authority-writes'
import {
  contentSnapshotSavedNode,
  diffSavedNodes,
  isPlainContainer,
  recordSavedNodeEntryJson,
  snapshotSavedNode,
  type SavedNode
} from './workspace-session-save-baseline-node'

export { isPlainContainer } from './workspace-session-save-baseline-node'

export type WorkspaceSessionSaveCandidate = {
  domain: string
  epoch: number
  node: SavedNode | undefined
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
  /** Test and e2e-oracle builds throw when a reused container was edited in place. */
  private readonly verifyReused =
    import.meta.env.MODE === 'test' ||
    (import.meta.env.MODE === 'e2e' && isMainLayoutCacheOracleEnabled())
  private readonly acknowledged = new Map<string, SavedNode>()
  /** Per-row WorktreeMeta JSON memo tied to this baseline lifetime; cleared on clear(). */
  worktreeMetaJsonCache = new WeakMap<object, CachedWorktreeMetaEntry>()

  get currentEpoch(): number {
    return this.epoch
  }

  hasAcknowledged(domain: string): boolean {
    return Boolean(this.acknowledged.get(domain)?.keys)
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
    ) => string | undefined | null = serializeProfileStateDomainEntry
  ): { patch?: ProfileStateDomainPatch; candidate: WorkspaceSessionSaveCandidate } {
    const depth = PROFILE_STATE_SPLIT_DOMAIN_DEPTHS.get(domain) ?? 0
    const content = isContentPatchedSaveDomain(domain)
    if (content && depth !== 1) {
      throw new Error(`Content-compared save domain must split one level deep: ${domain}`)
    }
    const previous = this.acknowledged.get(domain)
    // A whole save snapshots fresh, so an earlier in-place edit can never stay pinned in the baseline.
    const reused = mode === 'whole' ? undefined : previous
    const reuseUnchanged = ORCA_LAYOUT_OWNER_IS_MAIN && reused !== undefined
    const node = !isPlainContainer(value)
      ? undefined
      : content
        ? (contentSnapshotSavedNode(value, serializeEntry) ?? undefined)
        : snapshotSavedNode(
            value,
            depth,
            reused,
            reuseUnchanged,
            reuseUnchanged && this.verifyReused && Boolean(reused?.keys)
          )
    if (
      this.verifyReused &&
      import.meta.env.MODE === 'test' &&
      !content &&
      process.env.VITEST &&
      node
    ) {
      recordSavedNodeEntryJson(node)
    }
    const candidate: WorkspaceSessionSaveCandidate = { domain, epoch: this.epoch, node }
    if (mode === 'whole' || !node || !previous?.keys) {
      return { candidate }
    }
    const operations: ProfileStateDomainPatchOperation[] = []
    diffSavedNodes(node, previous, [], operations)
    return { patch: { domain, operations }, candidate }
  }

  /** Call only after the writer committed every candidate's domain. */
  acknowledge(candidates: readonly WorkspaceSessionSaveCandidate[]): void {
    for (const { domain, epoch, node } of candidates) {
      if (epoch !== this.epoch) {
        continue
      }
      if (node) {
        this.acknowledged.set(domain, node)
      } else {
        this.acknowledged.delete(domain)
      }
    }
  }

  /** After a failed or complete write; an acknowledgement already in flight is dropped too. */
  clear(): void {
    this.acknowledged.clear()
    this.worktreeMetaJsonCache = new WeakMap()
    this.epoch += 1
  }
}
