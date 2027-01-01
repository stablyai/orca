import { ipcRenderer } from 'electron'
import { coreIpc, subscribeCore } from '../core-ipc'
import type {
  NativeChatAppendedPayload,
  NativeChatReadSessionOptions,
  NativeChatReadSessionResult,
  NativeChatSubscriptionFrame
} from './native-chat-api'
import type { PreloadApi } from '../../api-types'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  NATIVE_CHAT_APPSHOT_CHANNEL,
  NATIVE_CHAT_COMPOSER_USED_CHANNEL,
  type NativeChatAppshotPayload
} from '#shared/native-chat/appshot/native-chat-appshot'
import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import type { GrokTranscriptLookup } from '../../../shared/native-chat/grok-transcript-lookup'
import {
  NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH,
  type NativeChatVisualTheme
} from '../../../shared/native-chat/visuals/native-chat-visual-shell'

const nativeChatAppendedListeners = new Map<string, (frame: NativeChatSubscriptionFrame) => void>()

let stopAppended: (() => void) | undefined

function dispatchNativeChatAppended(payload: NativeChatAppendedPayload): void {
  nativeChatAppendedListeners.get(payload.subscriptionId)?.(payload.frame)
}

export const nativeChatApi = {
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
    coreIpc.invoke('nativeChat:readSession', {
      agent,
      sessionId,
      limit,
      transcriptPath,
      wakeWslDistro: options?.wakeWslDistro,
      beforeOffset: options?.beforeOffset
    }),
  resolveGrokTranscriptPath: (lookup: GrokTranscriptLookup): Promise<string | null> =>
    coreIpc.invoke('nativeChat:resolveGrokTranscriptPath', lookup),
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
      stopAppended = subscribeCore('nativeChat:appended', dispatchNativeChatAppended)
    }
    nativeChatAppendedListeners.set(args.subscriptionId, onFrame)
    coreIpc.send('nativeChat:subscribe', args)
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
        stopAppended?.()
        stopAppended = undefined
      }
      coreIpc.send('nativeChat:unsubscribe', { subscriptionId: args.subscriptionId })
    }
  },
  captureFrame: (rect: {
    x: number
    y: number
    width: number
    height: number
  }): Promise<{ png: Uint8Array; width: number; height: number }> =>
    ipcRenderer.invoke('nativeChat:captureFrame', rect),
  onAppshot: (listener: (payload: NativeChatAppshotPayload) => void): (() => void) =>
    subscribeToIpc(NATIVE_CHAT_APPSHOT_CHANNEL, (_event, payload: NativeChatAppshotPayload) =>
      listener(payload)
    ),
  reportComposerUsed: (): void => ipcRenderer.send(NATIVE_CHAT_COMPOSER_USED_CHANNEL),
  getConversationNameFailureOutput: (sessionId: string): Promise<string | null> =>
    coreIpc.invoke('nativeChat:conversationNameFailureOutput', sessionId)
} satisfies PreloadApi['nativeChat']
