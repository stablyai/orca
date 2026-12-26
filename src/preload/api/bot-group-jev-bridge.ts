import { ipcRenderer } from 'electron'
import type { BotGroup } from '#shared/bots/groups/bot-group'

type GroupRevision = { groupId: string; revision: number }

export const botGroupJevApi = {
  configured: (id: string): Promise<boolean> => ipcRenderer.invoke('botGroupJev:configured', id),
  save: (
    settings: GroupRevision & { topics: Record<string, string>; key?: string | null }
  ): Promise<BotGroup> => ipcRenderer.invoke('botGroupJev:save', settings),
  choose: (draft: GroupRevision & { threadId?: string; text: string }): Promise<string | null> =>
    ipcRenderer.invoke('botGroupJev:choose', draft)
}
