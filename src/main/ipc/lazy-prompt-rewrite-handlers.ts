import type { Store } from '../persistence/loading-store/store'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import type { IpcHandleRegistrar } from './lazy-ipc-group'
import { registerLazyIpcGroup } from './lazy-ipc-group'

export const PROMPT_REWRITE_CHANNELS = [
  'nativeChat:rewritePrompt',
  'nativeChat:cancelRewrite'
] as const

export function registerLazyPromptRewriteHandlers(
  registrar: IpcHandleRegistrar,
  store: Store,
  environment?: CommitMessageAgentEnvironmentResolvers
): void {
  registerLazyIpcGroup(registrar, PROMPT_REWRITE_CHANNELS, async (ipc) => {
    const { registerPromptRewrite } = await import('./prompt-rewrite')
    registerPromptRewrite(ipc, store, environment)
  })
}
