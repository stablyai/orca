import type { Repo } from '#shared/repository/repo-types'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type { StructuredSessionLocations } from './structured-session-locations'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  assertPersistedAgentSessionStoreWritable,
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore,
  reconcileMigratedFolderSessionsAtStartup
} from './migrated-folder-workspace-rekey'
import type { NotificationAttentionAcknowledgement } from '#shared/notifications/notification-settings-types'

type FileTarget = Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>>

export type WorkspaceChatRecordsHost = {
  getStore(): RuntimeStore | null
  hasSavedRecords(): boolean
  openRecords(): Promise<AgentSessionRecordStore>
  /** A workspace's row on this machine, else the one its id alone names. */
  findLocalWorktree(worktreeId: string): ResolvedWorktree | null
  targetOf(worktree: ResolvedWorktree): FileTarget
  migrateTabSelections(worktreeIds: readonly (readonly [string, string])[]): void
}

/** The saved chat records of this host's workspaces: read by workspace, and re-keyed when one moves. */
export class WorkspaceChatRecords {
  constructor(
    private readonly host: WorkspaceChatRecordsHost,
    private readonly locations: StructuredSessionLocations
  ) {}

  async attentionAcknowledgement(
    worktreeSelector: string
  ): Promise<NotificationAttentionAcknowledgement> {
    const worktree = await this.locations.resolve(worktreeSelector)
    const host = getStructuredAgentSessionHost()
    const reads = host
      ? await host.reads.attentionReads.workspace(worktree)
      : await (await this.host.openRecords()).workspaceAttentionReads(worktree)
    return { worktree, reads }
  }

  /** This host's native-chat sessions of one workspace, matched on host, distro, id and kind. */
  async ofWorkspace(worktreeId: string, folderProject?: Repo) {
    // A local folder instance and its SSH counterpart can have the same id.
    const location = folderProject
      ? this.locations.ofRepo(folderProject, { id: worktreeId, path: folderProject.path })
      : await this.locations.resolve(`id:${worktreeId}`)
    return (await this.host.openRecords()).listWorkspaceSessions(location)
  }

  /** Every chat record this computer keeps, closed chats included, and the ids of those deleted
   *  from it; none before the first chat. */
  async listSaved(): Promise<{ saved: AgentSessionRecord[]; deletedIds: string[] }> {
    if (!this.host.hasSavedRecords()) {
      return { saved: [], deletedIds: [] }
    }
    const store = await this.host.openRecords()
    return { saved: store.listRecords(), deletedIds: store.deletedChats.sessionIds() }
  }

  assertWritable(): Promise<void> {
    return assertPersistedAgentSessionStoreWritable(
      () => this.host.hasSavedRecords(),
      () => this.host.openRecords()
    )
  }

  reconcileMigratedFolders(): Promise<void> {
    const store = this.host.getStore()
    return store
      ? reconcileMigratedFolderSessionsAtStartup(store, (pairs) => this.rekeyMigrated(pairs))
      : Promise.resolve()
  }

  async rekeyMigrated(
    worktreeIds: readonly (readonly [string, string])[]
  ): Promise<{ incomplete: boolean }> {
    if (worktreeIds.length === 0) {
      return { incomplete: false }
    }
    this.host.migrateTabSelections(worktreeIds)
    const opened = peekActiveAgentSessionRecordStore()
    if (!opened && !this.host.hasSavedRecords()) {
      return { incomplete: false }
    }
    return commitWorkspaceSessionRekeys(
      opened ?? (await this.host.openRecords()),
      worktreeIds,
      (toWorkspaceId) => {
        const worktree = this.host.findLocalWorktree(toWorkspaceId)
        return worktree ? this.locations.ofTarget(this.host.targetOf(worktree)) : null
      }
    )
  }
}
