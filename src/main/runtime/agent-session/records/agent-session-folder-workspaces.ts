import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionStoreTransactions } from './agent-session-store-transactions'
import {
  collectWorkspaceRekeySessionIds,
  hasLocalFolderWorkspaceRecords,
  type AgentSessionWorkspaceRekey
} from './agent-session-workspace-rekey'

/** The local folder workspaces chats were saved under at load, until a rekey moves their last chat. */
export class AgentSessionFolderWorkspaces {
  private readonly loadedIds: Set<string>

  constructor(
    private readonly transactions: Pick<
      AgentSessionStoreTransactions,
      'commandIfNeeded' | 'keyIndexes' | 'state'
    >,
    loadedIds?: ReadonlySet<string>
  ) {
    this.loadedIds = new Set(loadedIds)
  }

  hasLoadedLocalFolderWorkspaces = (): boolean => this.loadedIds.size > 0

  hasLoadedLocalFolderWorkspace = (workspaceId: string): boolean => this.loadedIds.has(workspaceId)

  rekeyWorkspaceLocations = async (
    rekeys: readonly AgentSessionWorkspaceRekey[]
  ): Promise<string[]> => {
    if (rekeys.length === 0) {
      return []
    }
    const applied = await this.transactions.commandIfNeeded(() => {
      const sessionIds = collectWorkspaceRekeySessionIds(
        this.transactions.state,
        this.transactions.keyIndexes,
        rekeys
      )
      return sessionIds.length > 0
        ? { kind: 'rekey-workspace-locations' as const, sessionIds, rekeys }
        : null
    })
    if (!applied || applied.length === 0) {
      return []
    }
    const localFromIds = new Set(
      rekeys
        .filter(
          (entry) => !entry.executionHostId || entry.executionHostId === LOCAL_EXECUTION_HOST_ID
        )
        .map((entry) => entry.fromWorkspaceId)
    )
    for (const entry of applied) {
      if (
        localFromIds.has(entry.fromWorkspaceId) &&
        this.loadedIds.has(entry.fromWorkspaceId) &&
        !hasLocalFolderWorkspaceRecords(
          this.transactions.state,
          this.transactions.keyIndexes,
          entry.fromWorkspaceId
        )
      ) {
        this.loadedIds.delete(entry.fromWorkspaceId)
      }
    }
    return applied.map((entry) => entry.sessionId)
  }
}
