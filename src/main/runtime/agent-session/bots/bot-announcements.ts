import { BotChangeNotices } from '../../../bots/core/bot-change-notices'
import type { BotController } from '../../../bots/core/bot-controller'
import { ProjectBoundBotMcpScopes } from '../../../bots/tools/project-bound-bot-mcp-scopes'
import type { BotChangeScope, BotNeedsYouCounts } from '#shared/bots/core/bot-change-scope'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'

/** Whom a chat was shared with just now, and who no longer has it. */
export type BotChatShareChange = {
  botId: string
  gained: readonly string[]
  lost: readonly string[]
}

/** Tells windows, clients and this host's own readers that a bot changed. */
export class BotAnnouncements {
  readonly notices: BotChangeNotices
  readonly projectBoundMcpScopes: ProjectBoundBotMcpScopes
  private readonly writeListeners = new Set<() => void>()
  private readonly chatShareListeners = new Set<(change: BotChatShareChange) => void>()

  constructor(
    private readonly deps: RuntimeBotsDeps,
    bots: BotController,
    needsYouCounts: () => Promise<BotNeedsYouCounts | null>
  ) {
    this.projectBoundMcpScopes = new ProjectBoundBotMcpScopes({
      bots,
      getStore: () => deps.host.store ?? undefined,
      notifyMcpServersChanged: () => deps.events.notifyMcpServersChanged(),
      botsChanged: (scope) => this.notices.changed(scope)
    })
    this.notices = new BotChangeNotices({
      emit: (scope) => this.emit(scope),
      hasBots: () => bots.list().length > 0,
      needsYouCounts
    })
  }

  onWritten(listener: () => void): () => void {
    this.writeListeners.add(listener)
    return () => this.writeListeners.delete(listener)
  }

  /** A bot was saved or removed; `catalogChanged` when its home workspace changed with it. */
  written(catalogChanged: boolean): void {
    if (catalogChanged) {
      this.deps.events.notifyReposChanged()
    } else {
      this.projectBoundMcpScopes.sync()
    }
    this.writeListeners.forEach((listener) => listener())
    this.notices.changed({ kinds: ['bot'] })
  }

  onChatSharesChanged(listener: (change: BotChatShareChange) => void): () => void {
    this.chatShareListeners.add(listener)
    return () => this.chatShareListeners.delete(listener)
  }

  chatSharesChanged(change: BotChatShareChange): void {
    this.chatShareListeners.forEach((listener) => listener(change))
    this.notices.changed({ botIds: [change.botId], kinds: ['chats'] })
  }

  emit(scope: BotChangeScope): void {
    this.deps.window.notifier?.botsChanged(scope)
    this.deps.events.emitClientEvent({ type: 'botsChanged', ...scope })
  }
}
