import {
  getConnectionExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { WORKTREE_ID_SEPARATOR } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '#shared/worktree/id'
import { WorktreeIdRequiresFullPathError } from '../lineage/worktree-id-requires-full-path-error'
import { getExplicitWorktreeIdSelector } from './runtime-worktree-selection'
import type { WorkspaceLookupsDeps } from './workspace-lookups-contract'
import { resolveWorktreeHostRouting } from './worktree-launch-host-repo'

/** Worktree ids that callers name outright, in the spelling this host's sessions, tabs and terminals use. */
export class ExplicitWorktreeIds {
  constructor(
    private readonly deps: Pick<WorkspaceLookupsDeps, 'host' | 'records' | 'sessions' | 'tabs'>
  ) {}

  /** The id a selector names outright, or null when it has to be looked up. */
  validated(selector: string | undefined): string | null {
    const worktreeId = getExplicitWorktreeIdSelector(selector)
    if (
      worktreeId &&
      !worktreeId.includes(WORKTREE_ID_SEPARATOR) &&
      this.deps.host.store?.getRepo(worktreeId)
    ) {
      // Why: a registered repo id is a known-invalid worktree id; reject early before fast paths or Git/SSH scans hide the mistake.
      throw new WorktreeIdRequiresFullPathError()
    }
    return worktreeId
  }

  /** Keeps host-owned session keys intact; accepts one path alias and rejects ambiguous matches. */
  sessionKeyOf(selector: string | undefined): string | null {
    const worktreeId = this.validated(selector)
    if (
      !worktreeId?.includes(WORKTREE_ID_SEPARATOR) ||
      this.deps.tabs().mobileSessionTabsByWorktree.has(worktreeId)
    ) {
      return worktreeId
    }
    const spellings = this.knownSpellings(worktreeId)
    if (spellings.has(worktreeId)) {
      return worktreeId
    }
    const aliases = [...spellings].filter((known) => worktreeIdsEqual(known, worktreeId))
    if (aliases.length > 1) {
      throw new Error('selector_ambiguous')
    }
    const alias = aliases[0]
    if (!alias) {
      return worktreeId
    }
    this.assertAliasOnOwnerHost(worktreeId, alias)
    return alias
  }

  private knownSpellings(worktreeId: string): Set<string> {
    // Why: clients normalize Windows paths, but tab maps retain the host's original spelling.
    const spellings = new Set([
      ...this.deps.tabs().mobileSessionTabsByWorktree.keys(),
      ...Object.keys(
        this.deps.sessions().getOwnWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree ?? {}
      )
    ])
    // Why: live PTYs keep their registered spelling, so an exact PTY key must never be rewritten.
    for (const pty of this.deps.records.ptysById.values()) {
      if (pty.connected) {
        spellings.add(pty.worktreeId)
      }
    }
    return spellings
  }

  private assertAliasOnOwnerHost(worktreeId: string, alias: string): void {
    const owner = resolveWorktreeHostRouting(this.deps.host.store?.getRepos?.() ?? [], {
      repoId: getRepoIdFromWorktreeId(worktreeId)
    })
    if (owner.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    if (owner.kind !== 'resolved') {
      return
    }
    const ownerIsRuntime = parseExecutionHostId(owner.hostId)?.kind === 'runtime'
    for (const ptyId of this.terminalsUnder(alias)) {
      const pty = this.deps.records.ptysById.get(ptyId)
      const hostId =
        getPtyExecutionHost(ptyId) ??
        (pty && !ownerIsRuntime ? getConnectionExecutionHostId(pty.connectionId) : null)
      // Conflicting aliases could rescue foreign PTYs; unattributed remote ids are valid only under runtime owners.
      if (hostId && hostId !== owner.hostId && (hostId !== 'foreign' || !ownerIsRuntime)) {
        throw new Error('worktree_execution_host_unresolved')
      }
    }
  }

  private terminalsUnder(worktreeId: string): Set<string> {
    const ptyIds = new Set<string>()
    for (const tab of this.deps.tabs().mobileSessionTabsByWorktree.get(worktreeId)?.tabs ?? []) {
      const ptyId =
        tab.type === 'terminal' && (tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId])
      if (ptyId) {
        ptyIds.add(ptyId)
      }
    }
    for (const [ptyId, pty] of this.deps.records.ptysById) {
      if (pty.connected && worktreeIdsEqual(pty.worktreeId, worktreeId)) {
        ptyIds.add(ptyId)
      }
    }
    return ptyIds
  }
}
