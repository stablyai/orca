import { ipcMain } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import type * as NativeChatIpc from './native-chat'
import { registerLazyIpcHandleGroup } from './lazy-ipc-handle-group'

const NATIVE_CHAT_HANDLE_CHANNELS = [
  'nativeChat:readSession',
  'nativeChat:resolveGrokTranscriptPath',
  'nativeChat:conversationNameFailureOutput'
] as const

export function registerLazyNativeChatHandlers(
  store: Store,
  environment?: CommitMessageAgentEnvironmentResolvers
): void {
  registerLazyIpcHandleGroup(
    ['nativeChat:rewritePrompt', 'nativeChat:cancelRewrite'],
    async (ipc) => {
      const { registerPromptRewrite } = await import('./prompt-rewrite')
      registerPromptRewrite(ipc, store, environment)
    }
  )
  let loadedModule: Promise<typeof NativeChatIpc> | null = null
  const loadModule = (): Promise<typeof NativeChatIpc> => {
    if (!loadedModule) {
      loadedModule = import('./native-chat').catch((error: unknown) => {
        loadedModule = null
        throw error
      })
    }
    return loadedModule
  }

  registerLazyIpcHandleGroup(NATIVE_CHAT_HANDLE_CHANNELS, async (ipc) => {
    const mod = await loadModule()
    mod.registerNativeChatHandleChannels(ipc)
  })

  ipcMain.on('nativeChat:subscribe', (event, args: NativeChatIpc.NativeChatSubscribeArgs) => {
    void loadModule()
      .then((mod) => {
        mod.handleNativeChatSubscribeEvent(event, args)
      })
      .catch(() => undefined)
  })

  ipcMain.on('nativeChat:unsubscribe', (event, args: { subscriptionId: string }) => {
    if (!loadedModule) {
      return
    }
    const senderId = event.sender.id
    void loadedModule
      .then((mod) => {
        mod.teardownSubscription(senderId, args.subscriptionId)
      })
      .catch(() => undefined)
  })
}
