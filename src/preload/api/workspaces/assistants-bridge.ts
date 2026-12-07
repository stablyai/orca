import { ipcRenderer } from 'electron'
import type {
  AssistantAddArgs,
  AssistantChatRow,
  AssistantRecord,
  AssistantRemoveArgs
} from '../../../shared/assistants/assistant-types'

export type AssistantsApi = {
  add: (args: AssistantAddArgs) => Promise<AssistantRecord>
  remove: (args: AssistantRemoveArgs) => Promise<void>
  chats: (args: { id: string }) => Promise<AssistantChatRow[]>
  openChat: (args: { id: string; sessionId: string }) => Promise<void>
}

export const assistantsApi: AssistantsApi = {
  add: (args) => ipcRenderer.invoke('assistants:add', args),
  remove: (args) => ipcRenderer.invoke('assistants:remove', args),
  chats: (args) => ipcRenderer.invoke('assistants:chats', args),
  openChat: (args) => ipcRenderer.invoke('assistants:openChat', args)
}
