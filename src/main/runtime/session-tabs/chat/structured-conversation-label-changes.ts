import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { partitionHoldsWorktree } from '../../workspaces/session-hosts/twin-repo-session-host'

type LabelBaseline = {
  hostId: WorkspaceSessionPartitionId | null
  claims: Map<WorkspaceSessionPartitionId, number>
  aliases: Map<string, string | null>
  /** Last unifiedTabs array read for this workspace from its owning host, to skip unchanged workspaces. */
  unifiedTabsRef?: readonly unknown[] | undefined
}

function routeClaim(session: WorkspaceSessionState | undefined, workspaceId: string): number {
  return (
    (partitionHoldsWorktree(session, workspaceId) ? 1 : 0) |
    ((session?.tabsByWorktree[workspaceId]?.length ?? 0) > 0 ? 2 : 0)
  )
}

function savedAliases(session: WorkspaceSessionState | undefined, workspaceId: string) {
  const aliases = new Map<string, string | null>()
  for (const tab of session?.unifiedTabs?.[workspaceId] ?? []) {
    if (tab.contentType === 'agent-session' && !aliases.has(tab.entityId)) {
      aliases.set(tab.entityId, tab.customLabel?.trim() || null)
    }
  }
  return aliases
}

/** Compatibility boundary for full window saves; retain only cached workspaces' title inputs. */
export class StructuredConversationLabelChanges {
  private readonly workspaces = new Map<string, LabelBaseline>()

  constructor(
    private readonly store: RuntimeStore | null,
    private readonly resolveHost: (workspaceId: string) => WorkspaceSessionPartitionId | null
  ) {}

  seed(workspaceId: string): void {
    if (this.workspaces.has(workspaceId)) {
      return
    }
    const hostId = this.resolveHost(workspaceId)
    const claims = new Map<WorkspaceSessionPartitionId, number>()
    for (const id of new Set<WorkspaceSessionPartitionId>([
      'local',
      ...(this.store?.getAllWorkspaceSessionPartitionIds?.() ?? [])
    ])) {
      const claim = routeClaim(this.store?.getWorkspaceSession?.(id), workspaceId)
      if (claim !== 0) {
        claims.set(id, claim)
      }
    }
    const hostSession = hostId ? this.store?.getWorkspaceSession?.(hostId) : undefined
    this.workspaces.set(workspaceId, {
      hostId,
      claims,
      aliases: savedAliases(hostSession, workspaceId),
      unifiedTabsRef: hostSession?.unifiedTabs?.[workspaceId]
    })
  }

  aliasesFor(workspaceId: string): ReadonlyMap<string, string | null> | undefined {
    return this.workspaces.get(workspaceId)?.aliases
  }

  forget(workspaceId: string): void {
    this.workspaces.delete(workspaceId)
  }

  reconcile(
    writtenHost: WorkspaceSessionPartitionId | null,
    routesDirty: boolean,
    writtenWorkspaces?: ReadonlySet<string>,
    _writtenRefs?: ReadonlySet<string>
  ): Map<string, Map<string, string | null>> {
    const changes = new Map<string, Map<string, string | null>>()
    if (this.workspaces.size === 0) {
      return changes
    }
    const sessions = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState | undefined>()
    const sessionFor = (id: WorkspaceSessionPartitionId) => {
      if (!sessions.has(id)) {
        sessions.set(id, this.store?.getWorkspaceSession?.(id))
      }
      return sessions.get(id)
    }
    const allHosts = new Set<WorkspaceSessionPartitionId>([
      'local',
      ...(this.store?.getAllWorkspaceSessionPartitionIds?.() ?? [])
    ])
    const hosts = writtenHost === null ? allHosts : new Set([writtenHost])
    // For a scoped single-partition write with clean routes, only the written workspaces can change
    // either their route claim in `writtenHost` or their `unifiedTabs` in that partition.
    // `writtenRefs` only names tab/pane/tombstone share refs, never worktree-keyed `unifiedTabs` or route claims.
    let scopedWorkspaceIds: Set<string> | null = null
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      writtenHost !== null &&
      writtenWorkspaces !== undefined &&
      allHosts.has(writtenHost)
    ) {
      scopedWorkspaceIds = new Set<string>()
      for (const rawKey of writtenWorkspaces) {
        const normalized = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
        scopedWorkspaceIds.add(rawKey)
        scopedWorkspaceIds.add(normalized)
        scopedWorkspaceIds.add(worktreeWorkspaceKey(normalized))
      }
    }
    const scopedCandidates = scopedWorkspaceIds && !routesDirty ? scopedWorkspaceIds : null
    let entries: Iterable<[string, LabelBaseline]>
    if (scopedCandidates) {
      const list: [string, LabelBaseline][] = []
      for (const workspaceId of scopedCandidates) {
        const baseline = this.workspaces.get(workspaceId)
        if (baseline) {
          list.push([workspaceId, baseline])
        }
      }
      entries = list
    } else {
      entries = this.workspaces
    }
    for (const [workspaceId, baseline] of entries) {
      let reroute = routesDirty || writtenHost === null
      if (writtenHost === null) {
        for (const id of baseline.claims.keys()) {
          if (!hosts.has(id)) {
            baseline.claims.delete(id)
          }
        }
      }
      if (!scopedWorkspaceIds || scopedWorkspaceIds.has(workspaceId)) {
        for (const id of hosts) {
          const claim = routeClaim(sessionFor(id), workspaceId)
          if ((baseline.claims.get(id) ?? 0) !== claim) {
            reroute = true
          }
          if (claim === 0) {
            baseline.claims.delete(id)
          } else {
            baseline.claims.set(id, claim)
          }
        }
      }
      const prevHost = baseline.hostId
      if (reroute) {
        baseline.hostId = this.resolveHost(workspaceId)
      }
      if (!reroute && baseline.hostId !== writtenHost) {
        continue
      }
      const ownerSession = baseline.hostId ? sessionFor(baseline.hostId) : undefined
      const nextUnifiedTabs = ownerSession?.unifiedTabs?.[workspaceId]
      if (
        ORCA_LAYOUT_OWNER_IS_MAIN &&
        baseline.hostId === prevHost &&
        nextUnifiedTabs === baseline.unifiedTabsRef
      ) {
        continue
      }
      baseline.unifiedTabsRef = nextUnifiedTabs
      const aliases = savedAliases(ownerSession, workspaceId)
      const changed = new Map<string, string | null>()
      for (const id of new Set([...baseline.aliases.keys(), ...aliases.keys()])) {
        const alias = aliases.get(id) ?? null
        if ((baseline.aliases.get(id) ?? null) !== alias) {
          changed.set(id, alias)
        }
      }
      baseline.aliases = aliases
      if (changed.size > 0) {
        changes.set(workspaceId, changed)
      }
    }
    return changes
  }
}
