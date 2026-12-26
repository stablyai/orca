import { ipcRenderer } from 'electron'
import type { SmartReplyRequest } from '#shared/bots/groups/bot-group-smart-replies'

export const botGroupJevApi = {
  configured: (id: string): Promise<boolean> => ipcRenderer.invoke('botGroupJev:configured', id),
  setKey: (id: string, key: string | null): Promise<void> =>
    ipcRenderer.invoke('botGroupJev:setKey', id, key),
  choose: (id: string, request: SmartReplyRequest): Promise<number | null> =>
    ipcRenderer.invoke('botGroupJev:choose', id, request)
}
