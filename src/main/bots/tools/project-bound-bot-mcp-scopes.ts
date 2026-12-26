import type { BotChangeScope } from '#shared/bots/core/bot-change-scope'
import type { BotController } from '../core/bot-controller'
import {
  diffProjectBoundBotMcpScopes,
  snapshotProjectBoundBotMcpScopes,
  type ProjectBoundBotMcpScopesSnapshot
} from '../workspaces/bot-project-session-context'

type ScopeStore = Parameters<typeof snapshotProjectBoundBotMcpScopes>[1]

export type ProjectBoundBotMcpScopesHost = {
  readonly bots: Pick<BotController, 'enabled' | 'list'>
  getStore(): ScopeStore
  notifyMcpServersChanged(): void
  botsChanged(scope: BotChangeScope): void
}

/** Project/repo catalog changes can shift a project-bound bot's MCP workspace key and checklist exclusions. */
export class ProjectBoundBotMcpScopes {
  private last: ProjectBoundBotMcpScopesSnapshot | null = null

  constructor(private readonly host: ProjectBoundBotMcpScopesHost) {}

  /** A bot's own save already told its readers; only the baseline moves. */
  sync(): void {
    this.last = this.host.bots.enabled()
      ? snapshotProjectBoundBotMcpScopes(this.host.bots.list(), this.host.getStore())
      : null
  }

  changed(): void {
    if (!this.host.bots.enabled()) {
      this.last = null
      return
    }
    const next = snapshotProjectBoundBotMcpScopes(this.host.bots.list(), this.host.getStore())
    const { changedBotIds, homeKeysChanged } = diffProjectBoundBotMcpScopes(this.last, next)
    this.last = next
    if (homeKeysChanged) {
      this.host.notifyMcpServersChanged()
    }
    if (changedBotIds.length > 0) {
      this.host.botsChanged({ botIds: changedBotIds, kinds: ['settings'] })
    }
  }
}
