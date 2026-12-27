/** One folder can hold several saved sets of details, one per identity. The host keeps one per folder. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { serializeOrcadMigrationValue } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { mergeSpellingWorktreeMeta } from '../../../workspaces/catalog/worktree-spelling-meta-merge'

type IdentityRow = { key: string; meta: WorktreeMeta & { instanceId: string } }

/** `state` itself when no folder has several. Tabs, chats and drafts are kept by folder, so only
 *  lineage names a dropped identity. One the export can't join stays, and still refuses the move. */
export function joinWslMoveWorktreeIdentities(
  state: PersistedState,
  /** Each moving worktree id, and the one its folder folds into. */
  shareIds: ReadonlyMap<string, string>
): PersistedState {
  let joined: PersistedState | null = null
  for (const [id, shareId] of shareIds) {
    const alias = composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, id)
    if ((state.worktreeIdentityAliases?.[alias] ?? []).length < 2) {
      continue
    }
    const keys = linkedIdentities(state, alias, shareId, shareIds)
    const rows = joinableRows(state, id, keys)
    if (!rows || namedByAnotherFolder(state, keys, shareId, shareIds)) {
      continue
    }
    const [kept, ...dropped] = rows
    joined ??= copyForJoin(state)
    let meta: WorktreeMeta = kept.meta
    for (const row of dropped) {
      meta = mergeSpellingWorktreeMeta(meta, row.meta) ?? meta
      restampLineage(joined, id, row.meta.instanceId, kept.meta.instanceId)
    }
    joined.worktreeMetaByIdentity = { ...joined.worktreeMetaByIdentity, [kept.key]: meta }
    joined.worktreeIdentityAliases = { ...joined.worktreeIdentityAliases, [alias]: [kept.key] }
    delete joined.worktreeMeta[id]
  }
  return joined ?? state
}

/** The folder's identities, through any other spelling that shares one: joined pair by pair, a set
 *  only one spelling holds is lost, or beats a newer one. */
function linkedIdentities(
  state: PersistedState,
  alias: string,
  shareId: string,
  shareIds: ReadonlyMap<string, string>
): string[] {
  const aliases = state.worktreeIdentityAliases ?? {}
  const linked = new Set(aliases[alias])
  let waiting = [...shareIds].flatMap(([id, share]) =>
    share === shareId
      ? [aliases[composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, id)] ?? []]
      : []
  )
  for (let size = 0; size !== linked.size;) {
    size = linked.size
    waiting = waiting.filter((keys) => {
      const isLinked = keys.some((key) => linked.has(key))
      if (isLinked) {
        keys.forEach((key) => linked.add(key))
      }
      return !isLinked
    })
  }
  return [...linked]
}

/** Newest first, in the order readers resolve them; null when a row isn't plainly this folder's. */
function joinableRows(
  state: PersistedState,
  id: string,
  keys: readonly string[]
): IdentityRow[] | null {
  const rows: IdentityRow[] = []
  for (const key of keys) {
    const meta = state.worktreeMetaByIdentity?.[key]
    const instanceId = meta?.instanceId
    const isLocal = (meta?.hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
    if (!meta || !instanceId || !isLocal || key !== localIdentity(id, instanceId)) {
      return null
    }
    rows.push({ key, meta: { ...meta, instanceId } })
  }
  const locatorRow = state.worktreeMeta[id]
  if (locatorRow && !rows.some((row) => sameDetails(row.meta, locatorRow))) {
    return null
  }
  return rows.sort(
    (a, b) =>
      (b.meta.lastActivityAt ?? 0) - (a.meta.lastActivityAt ?? 0) || (b.key > a.key ? 1 : -1)
  )
}

function localIdentity(worktreeId: string, instanceId: string): string {
  return canonicalWorktreeIdentity({
    worktreeId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    instanceId
  })
}

function sameDetails(left: WorktreeMeta, right: WorktreeMeta): boolean {
  const onHost = (meta: WorktreeMeta): string =>
    serializeOrcadMigrationValue({ ...meta, hostId: LOCAL_EXECUTION_HOST_ID })
  return onHost(left) === onHost(right)
}

/** An identity a different folder also names is another workspace's. */
function namedByAnotherFolder(
  state: PersistedState,
  keys: readonly string[],
  shareId: string,
  shareIds: ReadonlyMap<string, string>
): boolean {
  return Object.entries(state.worktreeIdentityAliases ?? {}).some(([alias, others]) => {
    const other = getWorktreeIdFromHostIdentity(alias)
    return (
      (getExecutionHostIdFromWorktreeHostIdentity(alias) !== LOCAL_EXECUTION_HOST_ID ||
        (shareIds.get(other) ?? other) !== shareId) &&
      others.some((key) => keys.includes(key))
    )
  })
}

function copyForJoin(state: PersistedState): PersistedState {
  return {
    ...state,
    worktreeMeta: { ...state.worktreeMeta },
    worktreeLineageById: structuredClone(state.worktreeLineageById),
    workspaceLineageByChildKey: structuredClone(state.workspaceLineageByChildKey)
  }
}

/** Lineage names a workspace by instance too; a stamp that was already out of date stays so. */
export function restampLineage(state: PersistedState, id: string, from: string, to: string): void {
  for (const lineage of Object.values(state.worktreeLineageById)) {
    if (lineage.worktreeId === id && lineage.worktreeInstanceId === from) {
      lineage.worktreeInstanceId = to
    }
    if (lineage.parentWorktreeId === id && lineage.parentWorktreeInstanceId === from) {
      lineage.parentWorktreeInstanceId = to
    }
  }
  const key = worktreeWorkspaceKey(id)
  for (const lineage of Object.values(state.workspaceLineageByChildKey)) {
    if (lineage.childWorkspaceKey === key && lineage.childInstanceId === from) {
      lineage.childInstanceId = to
    }
    if (lineage.parentWorkspaceKey === key && lineage.parentInstanceId === from) {
      lineage.parentInstanceId = to
    }
  }
}
