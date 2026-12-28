import type {
  DesktopChatReply,
  DesktopChatRequest
} from '#shared/agent-conversations/desktop-chat-snapshot'
import { ipcRenderer } from 'electron'
import type {
  NativeChatAppendedPayload,
  NativeChatReadSessionOptions,
  NativeChatReadSessionResult,
  NativeChatSubscriptionFrame
} from './native-chat-api'
import type { PreloadApi } from '../../api-types'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { GrokTranscriptLookup } from '../../../shared/native-chat/grok-transcript-lookup'
import {
  NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH,
  type NativeChatVisualTheme
} from '../../../shared/native-chat/visuals/native-chat-visual-shell'

const nativeChatAppendedListeners = new Map<string, (frame: NativeChatSubscriptionFrame) => void>()

function dispatchNativeChatAppended(
  _event: Electron.IpcRendererEvent,
  payload: NativeChatAppendedPayload
): void {
  nativeChatAppendedListeners.get(payload.subscriptionId)?.(payload.frame)
}

export const nativeChatApi = {
  onSnapshotRequest(read: (request: DesktopChatRequest) => Promise<DesktopChatReply['agents']>) {
    const receive = async (
      _event: Electron.IpcRendererEvent,
      request: DesktopChatRequest & { requestId: string }
    ) => {
      const agents = await read(request).catch(() => [])
      ipcRenderer.send('nativeChat:snapshotReply', { requestId: request.requestId, agents })
    }
    ipcRenderer.on('nativeChat:requestSnapshot', receive)
    return () => ipcRenderer.removeListener('nativeChat:requestSnapshot', receive)
  },
  // Acknowledge the in-memory snapshot before guest creation can start its preload.
  publishVisualGuestTheme: (theme: NativeChatVisualTheme): void => {
    ipcRenderer.sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, theme)
  },
  readSession: (
    agent: AgentType,
    sessionId: string,
    limit?: number,
    transcriptPath?: string,
    options?: NativeChatReadSessionOptions
  ): Promise<NativeChatReadSessionResult> =>
    ipcRenderer.invoke('nativeChat:readSession', {
      agent,
      sessionId,
      limit,
      transcriptPath,
      wakeWslDistro: options?.wakeWslDistro,
      beforeOffset: options?.beforeOffset
    }),
  resolveGrokTranscriptPath: (lookup: GrokTranscriptLookup): Promise<string | null> =>
    ipcRenderer.invoke('nativeChat:resolveGrokTranscriptPath', lookup),
  subscribe: (
    args: {
      subscriptionId: string
      agent: AgentType
      sessionId: string
      transcriptPath?: string
      limit?: number
      wakeWslDistro?: boolean
    },
    onFrame: (frame: NativeChatSubscriptionFrame) => void
  ): (() => void) => {
    if (nativeChatAppendedListeners.size === 0) {
      ipcRenderer.on('nativeChat:appended', dispatchNativeChatAppended)
    }
    nativeChatAppendedListeners.set(args.subscriptionId, onFrame)
    ipcRenderer.send('nativeChat:subscribe', args)
    let unsubscribed = false
    return () => {
      if (unsubscribed) {
        return
      }
      unsubscribed = true
      if (nativeChatAppendedListeners.get(args.subscriptionId) === onFrame) {
        nativeChatAppendedListeners.delete(args.subscriptionId)
      }
      if (nativeChatAppendedListeners.size === 0) {
        ipcRenderer.removeListener('nativeChat:appended', dispatchNativeChatAppended)
      }
      ipcRenderer.send('nativeChat:unsubscribe', { subscriptionId: args.subscriptionId })
    }
  },
  captureFrame: (rect: {
    x: number
    y: number
    width: number
    height: number
  }): Promise<{ png: Uint8Array; width: number; height: number }> =>
    ipcRenderer.invoke('nativeChat:captureFrame', rect),
  getConversationNameFailureOutput: (sessionId: string): Promise<string | null> =>
    ipcRenderer.invoke('nativeChat:conversationNameFailureOutput', sessionId)
} satisfies PreloadApi['nativeChat']
