import { ipcRenderer } from 'electron'
import type { SleepingMailUiApi } from './ui-sleeping-mail-api'
import type {
  ChatDraftProbeReply,
  ChatDraftProbeRequest
} from '../../../shared/agent-conversations/agent-chat-draft-probe'

export type ChatDraftProbeUiApi = {
  onProbeChatDraft: (callback: (data: ChatDraftProbeRequest) => void) => () => void
  replyChatDraftProbe: (reply: ChatDraftProbeReply) => void
}

/** The window-side requests main makes of the renderer through its own reply channels. */
export type WindowRequestUiApi = SleepingMailUiApi & ChatDraftProbeUiApi

export const chatDraftProbeUiApi = {
  onProbeChatDraft: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, data: ChatDraftProbeRequest) =>
      callback(data)
    ipcRenderer.on('ui:probeChatDraft', listener)
    return () => ipcRenderer.removeListener('ui:probeChatDraft', listener)
  },
  replyChatDraftProbe: (reply) => ipcRenderer.send('ui:chatDraftProbeReply', reply)
} satisfies ChatDraftProbeUiApi
