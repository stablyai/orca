import type { BotControllerDependencies } from './bot-controller'
import { requireBotStore, requireStoredBot } from './bot-controller-store'
import {
  readWorkspaceChatPlacements,
  writeWorkspaceChatPlacement
} from './bot-workspace-chat-placement-store'

type Deps = Pick<
  BotControllerDependencies,
  'getStore' | 'notifyBotsWritten' | 'botsRoot' | 'filesystem'
>

export class BotChatPlacements {
  constructor(
    private readonly deps: Deps,
    private readonly serialize: <T>(work: () => Promise<T>) => Promise<T>
  ) {}

  read(botId: string) {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      return readWorkspaceChatPlacements(requireStoredBot(store, botId), this.deps)
    })
  }

  place(botId: string, instanceId: string, chatId: string | null) {
    return this.serialize(async () => {
      const store = requireBotStore(this.deps.getStore())
      const bot = requireStoredBot(store, botId)
      const result = await writeWorkspaceChatPlacement(bot, this.deps, instanceId, chatId)
      // The visible projection changes only after the durable sidecar replace succeeds.
      if (result.changed) {
        this.deps.notifyBotsWritten(false)
      }
      return result
    })
  }
}
