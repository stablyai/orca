import { ipcRenderer } from 'electron'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import type {
  BotGroupSmartSettings,
  BotGroupSmartSend
} from '#shared/bots/groups/bot-group-command-schemas'

export const botGroupJevApi = {
  configured: (id: string): Promise<boolean> => ipcRenderer.invoke('botGroupJev:configured', id),
  save: (settings: BotGroupSmartSettings): Promise<BotGroup> =>
    ipcRenderer.invoke('botGroupJev:save', settings),
  send: (
    post: BotGroupSmartSend
  ): Promise<BotGroupMessage | 'unavailable' | 'rosterChanged' | null> =>
    ipcRenderer.invoke('botGroupJev:send', post)
}
