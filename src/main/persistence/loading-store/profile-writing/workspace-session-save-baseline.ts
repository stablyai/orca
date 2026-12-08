import { types } from 'node:util'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { PROFILE_STATE_SPLIT_DOMAIN_DEPTHS } from '../../profile-state/document-parts/profile-state-document-parts'
import type {
  ProfileStateDomainPatch,
  ProfileStateDomainPatchOperation
} from '../../profile-state/documents/profile-state-domain-patches'
import { isContentPatchedSaveDomain } from '../../profile-save-domains'
import { serializeProfileStateDomainEntry } from './profile-state-authority-writes'
import { diffSavedNodes, type SavedNode } from './workspace-session-save-baseline-diff'

export type ContentSaveUnchangedToken = {
  readonly ref: object
  readonly version: number
}

export type WorkspaceSessionSaveCandidate = {
  domain: string
  epoch: number
  node: SavedNode | undefined
}

// Anything JSON.stringify would not write as a plain key list is compared and saved whole.
export function isPlainContainer(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return (
    (prototype === Object.prototype || prototype === null) &&
    !('toJSON' in value && typeof value.toJSON === 'function')
  )
}

function snapshot(
  value: unknown,
  depth: number,
  previous?: SavedNode,
  reuseUnchanged = false
): SavedNode {
  if (depth === 0 || !isPlainContainer(value)) {
    return { value }
  }
  if (
    reuseUnchanged &&
    previous &&
    previous.value === value &&
    previous.keys &&
    (previous.children || previous.values)
  ) {
    return previous
  }
  if (reuseUnchanged && depth === 1) {
    const keys: string[] = []
    const values: unknown[] = []
    for (const key of Object.keys(value)) {
      const child = value[key]
      if (child !== undefined && typeof child !== 'function' && typeof child !== 'symbol') {
        keys.push(key)
        values.push(child)
      }
    }
    return { value, keys, values }
  }
  let previousChildrenByKey: Map<string, SavedNode> | undefined
  if (reuseUnchanged && depth > 1 && previous?.keys && previous.children) {
    previousChildrenByKey = new Map<string, SavedNode>()
    for (let i = 0; i < previous.keys.length; i++) {
      previousChildrenByKey.set(previous.keys[i]!, previous.children[i]!)
    }
  }
  const keys: string[] = []
  const children: SavedNode[] = []
  for (const key of Object.keys(value)) {
    const child = value[key]
    // JSON.stringify drops these members.
    if (child !== undefined && typeof child !== 'function' && typeof child !== 'symbol') {
      keys.push(key)
      children.push(snapshot(child, depth - 1, previousChildrenByKey?.get(key), reuseUnchanged))
    }
  }
  return { value, keys, children }
}

/** A depth-1 domain by each entry's JSON; null when only a whole save writes it as it should. */
function contentSnapshot(
  value: Record<string, unknown>,
  serializeEntry: (key: string, value: unknown) => string | undefined | null,
  previous?: SavedNode,
  reuseUnchanged = false,
  unchangedToken?: ContentSaveUnchangedToken
): SavedNode | null {
  if (types.isProxy(value)) {
    return null
  }
  if (
    reuseUnchanged &&
    unchangedToken &&
    previous?.unchangedRef === unchangedToken.ref &&
    previous.unchangedVersion === unchangedToken.version &&
    previous.keys &&
    previous.children
  ) {
    return previous
  }
  const keys: string[] = []
  const children: SavedNode[] = []
  for (const key of Object.keys(value)) {
    const json = serializeEntry(key, value[key])
    if (json === null) {
      return null
    }
    // The whole domain's JSON drops these entries too.
    if (json !== undefined) {
      keys.push(key)
      children.push({ content: json })
    }
  }
  return reuseUnchanged && unchangedToken
    ? {
        keys,
        children,
        unchangedRef: unchangedToken.ref,
        unchangedVersion: unchangedToken.version
      }
    : { keys, children }
}

// Tests record each captured entry's JSON so an in-place edit that skips clear() fails loudly.

function recordEntryJson(node: SavedNode): void {
  if (node.children) {
    node.children.forEach(recordEntryJson)
  } else {
    node.json = JSON.stringify(node.value)
  }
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
  private readonly acknowledged = new Map<string, SavedNode>()
  /** Per-row WorktreeMeta JSON memo tied to this baseline lifetime; cleared on clear(). */
  worktreeMetaJsonCache = new WeakMap<object, CachedWorktreeMetaEntry>()
  private readonly reuseUnchangedSubtrees: boolean

  constructor(options?: { reuseUnchangedSubtrees?: boolean }) {
    this.reuseUnchangedSubtrees =
      options?.reuseUnchangedSubtrees ??
      (ORCA_LAYOUT_OWNER_IS_MAIN &&
        !(import.meta.env.MODE === 'test' && Boolean(process.env.VITEST)))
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
    ) => string | undefined | null = serializeProfileStateDomainEntry,
    unchangedToken?: ContentSaveUnchangedToken
  ): { patch?: ProfileStateDomainPatch; candidate: WorkspaceSessionSaveCandidate } {
    const depth = PROFILE_STATE_SPLIT_DOMAIN_DEPTHS.get(domain) ?? 0
    const content = isContentPatchedSaveDomain(domain)
    if (content && depth !== 1) {
      throw new Error(`Content-compared save domain must split one level deep: ${domain}`)
    }
    const previous = this.acknowledged.get(domain)
    const node = !isPlainContainer(value)
      ? undefined
      : content
        ? (contentSnapshot(
            value,
            serializeEntry,
            previous,
            this.reuseUnchangedSubtrees,
            unchangedToken
          ) ?? undefined)
        : snapshot(value, depth, previous, this.reuseUnchangedSubtrees)
    if (
      import.meta.env.MODE === 'test' &&
      node &&
      !content &&
      process.env.VITEST &&
      !this.reuseUnchangedSubtrees
    ) {
      recordEntryJson(node)
    }
    const candidate = { domain, epoch: this.epoch, node }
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
