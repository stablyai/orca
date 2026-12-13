// The runtime's bot change notices: what windows and phones re-read when bots, their settings,
// groups, access requests or linked workers change on this host.
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import {
  diffProjectBoundBotMcpScopes,
  snapshotProjectBoundBotMcpScopes
} from '../bots/bot-project-session-context'
import type { DispatchRowChange } from './orchestration/db/worker-status-notice'
import { OrcaRuntimeWithBots } from './orca-runtime-bots'

export abstract class OrcaRuntimeWithBotChanges extends OrcaRuntimeWithBots {
  /** Project/repo catalog changes can shift a project-bound bot's MCP workspace key and checklist exclusions. */
  notifyProjectBoundBotMcpScopesChanged(): void {
    if (!this.bots.enabled()) {
      this.lastProjectBoundBotMcpScopes = null
      return
    }
    const next = snapshotProjectBoundBotMcpScopes(this.bots.list(), this.store ?? undefined)
    const { changedBotIds, homeKeysChanged } = diffProjectBoundBotMcpScopes(
      this.lastProjectBoundBotMcpScopes,
      next
    )
    this.lastProjectBoundBotMcpScopes = next
    if (homeKeysChanged) {
      this.notifyMcpServersChanged()
    }
    if (changedBotIds.length > 0) {
      this.botChangeNotices.changed({ botIds: changedBotIds, kinds: ['settings'] })
    }
  }

  /** Something a bot's settings or cards show changed on this host; windows and phones re-read.
   *  Unscoped, every reader re-reads. */
  notifyBotsChanged(scope: BotChangeScope = {}): void {
    this.botChangeNotices.changed(scope)
  }

  /** This host's waiting access requests changed; windows and phones re-read them. */
  notifyBotAccessRequestsChanged(): void {
    this.botChangeNotices.changed({ kinds: ['access'] })
  }

  /** A group's room, members or latest message changed; windows and phones re-read the groups, and
   *  open rooms of `groupIds` (every room when absent) re-read their page. */
  notifyBotGroupsChanged(groupIds?: readonly string[]): void {
    this.botChangeNotices.changed({ kinds: ['groups'], ...(groupIds ? { groupIds } : {}) })
  }

  /** A paired server's worker verdicts changed: their bots re-read (all, if a bot can't be read). */
  protected botFederatedWorkersChanged(dispatchIds: readonly string[]): void {
    this.botChatTreeWorkers.drop(dispatchIds)
    this.botItems.workersWritten(dispatchIds)
    const botIds = this.botChatTreeIndex?.ownersOf(dispatchIds) ?? null
    if (botIds?.length !== 0) {
      this.botChangeNotices.changed({ ...(botIds ? { botIds } : {}), kinds: ['workers'] })
    }
  }

  protected botDispatchChanged(dispatchId: string | null, change: DispatchRowChange): void {
    this.botChatTreeWorkers.rowChanged(dispatchId, change)
    this.botItems.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
    if (change !== 'deleted') {
      this.botItems.dispatchChanged(dispatchId)
    }
    if (this.botChatTreeIndex) {
      this.botChatTreeIndex.dispatchLinkChanged(dispatchId, change)
    } else {
      this.botChangeNotices.changed({ kinds: ['workers'] })
    }
  }
}
