import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { AgentSessionRecordStore } from '../../agent-session/records/agent-session-record-store'
import type { StructuredSessionLocations } from './structured-session-locations'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { RuntimeWorkspaceFileTargets } from '../../workspaces/workspace-file-session-targets'
import type { GitWorktreeSelectorOptions } from '../../workspaces/catalog/workspace-selector-candidates'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  assertPersistedAgentSessionStoreWritable,
  commitWorkspaceSessionRekeys,
  peekActiveAgentSessionRecordStore,
  reconcileMigratedFolderSessionsAtStartup
} from './migrated-folder-workspace-rekey'
import type { NotificationAttentionAcknowledgement } from '#shared/notifications/notification-settings-types'

type FileTarget = Awaited<ReturnType<RuntimeWorkspaceFileTargets['resolveFileTarget']>>

type WorkspaceChatRecordsHost = {
  getStore(): RuntimeStore | null
  hasSavedRecords(): boolean
  openRecords(): Promise<AgentSessionRecordStore>
  /** A workspace's row on this machine, else the one its id alone names. */
  findLocalWorktree(worktreeId: string): ResolvedWorktree | null
  /** The folder a chat of any workspace starts in, a folder workspace's too. */
  folderOf(workspaceId: string): Promise<string | null>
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
    worktreeSelector: string,
    options?: GitWorktreeSelectorOptions
  ): Promise<NotificationAttentionAcknowledgement> {
    const worktree = await this.locations.resolve(worktreeSelector, options)
    const host = getStructuredAgentSessionHost()
    const reads = host
      ? await host.reads.attentionReads.workspace(worktree)
      : await (await this.host.openRecords()).workspaceAttentionReads(worktree)
    return { worktree, reads }
  }

  /** This host's native-chat sessions of one workspace, matched on host, distro, id and kind. */
  async ofWorkspace(worktreeId: string) {
    const location = await this.locations.resolve(`id:${worktreeId}`)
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

  /**
   * This computer's chats an agent holds a conversation for, also ones this build can't fully read.
   * Rejects when a saved chat doesn't even say where it belongs: the list would miss it.
   */
  async listContinuable(): Promise<
    { sessionId: string; workspaceId: string; name: string | null }[]
  > {
    if (!this.host.hasSavedRecords()) {
      return []
    }
    const store = await this.host.openRecords()
    if (store.conversationCount() < store.listHeldSessionIds().length) {
      throw new Error('saved_chat_unreadable')
    }
    return store
      .listConversations()
      .filter(
        ({ location, neverStarted }) =>
          location.executionHostId === LOCAL_EXECUTION_HOST_ID && !neverStarted
      )
      .map(({ sessionId, location, conversationName }) => ({
        sessionId,
        workspaceId: location.workspaceId,
        name: conversationName ?? null
      }))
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

  /** The workspace a chat's record names now; null when this build can't read or change the record. */
  async workspaceOf(sessionId: string): Promise<string | null> {
    const store = peekActiveAgentSessionRecordStore() ?? (await this.host.openRecords())
    return store.readOnly || store.isSessionUnreadable(sessionId)
      ? null
      : (store.getConversation(sessionId)?.location.workspaceId ?? null)
  }

  /** One chat goes to another workspace on its host; it keeps starting in the folder its conversation belongs to.
   *  Only `moved` says this call wrote it there; a throw after `onWriting` may have. */
  async moveChat(
    sessionId: string,
    fromWorkspaceId: string,
    toWorkspaceId: string,
    onWriting?: () => void
  ): Promise<'moved' | 'already-there' | 'busy' | 'elsewhere'> {
    const store = peekActiveAgentSessionRecordStore() ?? (await this.host.openRecords())
    const record = store.getConversation(sessionId)
    if (!record) {
      // A chat this build can't read keeps its tab where its record says.
      return store.isSessionUnreadable(sessionId) ? 'busy' : 'already-there'
    }
    if (store.readOnly) {
      return 'busy'
    }
    const { location } = record
    if (location.workspaceId === toWorkspaceId) {
      return 'already-there'
    }
    const target = await this.locations.resolve(`id:${toWorkspaceId}`)
    if (
      location.workspaceId !== fromWorkspaceId ||
      target.executionHostId !== location.executionHostId ||
      target.wslDistro !== location.wslDistro
    ) {
      return 'elsewhere'
    }
    const saved = store.getRecord(sessionId)
    if (saved?.launchDirectory === undefined) {
      const source =
        this.host.findLocalWorktree(fromWorkspaceId)?.path ??
        (await this.host.folderOf(fromWorkspaceId))
      if (!source) {
        return 'elsewhere'
      }
      await store.pinLaunchDirectory(sessionId, source)
    }
    onWriting?.()
    const updated = await store.rekeyWorkspaceLocations([
      {
        sessionId,
        fromWorkspaceId,
        toWorkspaceId,
        toWorkspaceKind: target.workspaceKind,
        executionHostId: target.executionHostId,
        toWslDistro: target.wslDistro
      }
    ])
    getStructuredAgentSessionHost()?.tabs.rekeyWorkspaceLocations(updated)
    return updated.length > 0 ? 'moved' : 'busy'
  }
}
