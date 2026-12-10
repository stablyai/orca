import { Layers } from 'lucide-react'
import { sortCollectionsByOrder } from '../../../../shared/collections'
import type { Collection } from '../../../../shared/collection-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { PINNED_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import type { Row } from '../../../../shared/sidebar-list/row-types'

export const COLLECTION_GROUP_META = {
  tone: 'text-foreground',
  icon: Layers
} as const

/** Collection rows duplicate project-list rows; reorder and preference machinery must skip them. */
export function isCollectionSectionKey(sectionKey: string | undefined): boolean {
  return sectionKey?.startsWith('collection:') === true
}

/** Pinned stays topmost; collection sections slot between it and the untouched project list. */
export function insertCollectionRowsAfterPinned(
  builtRows: readonly Row[],
  collectionRows: readonly Row[]
): Row[] {
  if (collectionRows.length === 0) {
    return [...builtRows]
  }
  let pinnedEnd = 0
  const first = builtRows[0]
  if (first?.type === 'header' && first.key === PINNED_GROUP_KEY) {
    pinnedEnd = 1
    while (pinnedEnd < builtRows.length && builtRows[pinnedEnd].type !== 'header') {
      pinnedEnd++
    }
  }
  return [...builtRows.slice(0, pinnedEnd), ...collectionRows, ...builtRows.slice(pinnedEnd)]
}

type RepoBlock = { repoId: string; repo: Repo | undefined; members: Worktree[] }

/** One block per collection, members grouped under repo sub-headers. Row keys are namespaced
 *  because a worktree may render in several collections and in the project list below. */
export function buildCollectionRows(input: {
  collections: readonly Collection[]
  worktrees: readonly Worktree[]
  /** Host-scoped: same-id registrations on two hosts resolve to each member's own repo. */
  repoOf: (worktree: Worktree) => Repo | undefined
  collapsedGroups: ReadonlySet<string>
  repoOrder?: Map<string, number>
}): Row[] {
  const { collections, worktrees, repoOf, collapsedGroups, repoOrder } = input
  if (collections.length === 0) {
    return []
  }
  const blocksByCollection = new Map<string, Map<string, RepoBlock>>()
  for (const worktree of worktrees) {
    const repo = repoOf(worktree)
    const hostId = repo ? getRepoExecutionHostId(repo) : LOCAL_EXECUTION_HOST_ID
    // Why: same-id registrations on two hosts get their own blocks; local keeps the bare repo id.
    const blockKey =
      hostId === LOCAL_EXECUTION_HOST_ID ? worktree.repoId : `${worktree.repoId}@${hostId}`
    for (const collectionId of worktree.collectionIds ?? []) {
      let blocks = blocksByCollection.get(collectionId)
      if (!blocks) {
        blocks = new Map()
        blocksByCollection.set(collectionId, blocks)
      }
      const block = blocks.get(blockKey) ?? { repoId: worktree.repoId, repo, members: [] }
      block.members.push(worktree)
      blocks.set(blockKey, block)
    }
  }
  const rows: Row[] = []
  for (const collection of sortCollectionsByOrder(collections)) {
    const blocks = blocksByCollection.get(collection.id) ?? new Map<string, RepoBlock>()
    let memberCount = 0
    for (const block of blocks.values()) {
      memberCount += block.members.length
    }
    const headerKey = `collection:${collection.id}`
    // Why: an empty collection still shows its header so it stays discoverable and deletable.
    rows.push({
      type: 'header',
      key: headerKey,
      label: collection.name,
      count: memberCount,
      icon: { kind: 'collection' },
      collection
    })
    if (collapsedGroups.has(headerKey)) {
      continue
    }
    // Why: repo blocks follow the sidebar's own repo order so both views read the same.
    const orderedBlocks = [...blocks.entries()].sort(
      ([, left], [, right]) =>
        (repoOrder?.get(left.repoId) ?? Number.MAX_SAFE_INTEGER) -
        (repoOrder?.get(right.repoId) ?? Number.MAX_SAFE_INTEGER)
    )
    for (const [blockKey, { repoId, repo, members }] of orderedBlocks) {
      const repoHeaderKey = `${headerKey}:repo:${blockKey}`
      rows.push({
        type: 'header',
        key: repoHeaderKey,
        label: repo?.displayName ?? repoId,
        count: members.length,
        icon: { kind: 'collection' },
        repo,
        collection
      })
      if (collapsedGroups.has(repoHeaderKey)) {
        continue
      }
      for (const worktree of members) {
        rows.push({
          type: 'item',
          // Why: same-id copies on two hosts can share a collection, so keys carry the host.
          rowKey: `${headerKey}:${getWorktreeHostIdentity(worktree)}`,
          sectionKey: repoHeaderKey,
          worktree,
          repo,
          depth: 0,
          groupDepth: 1,
          isLastLineageChild: false,
          lineageChildCount: 0
        })
      }
    }
  }
  return rows
}
