import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
  type AiVaultConversationMarkdownArgs,
  type AiVaultFirstUserPromptArgs
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { handleAiVaultGetFirstUserPrompt } from '../../ai-vault/prompts/session-first-user-prompt-handler'

export function registerAiVaultTranscriptHandlers(
  ipc: IpcHandleRegistrar,
  getUserDataPath?: () => string
) {
  ipc.handle('aiVault:getFirstUserPrompt', (_event, args?: AiVaultFirstUserPromptArgs) =>
    handleAiVaultGetFirstUserPrompt(args)
  )
  ipc.handle(
    'aiVault:exportConversationMarkdown',
    async (_event, args: AiVaultConversationMarkdownArgs) => {
      const host = parseRoutableExecutionHostId(args.executionHostId)
      if (host?.kind === 'runtime') {
        const { callRuntimeEnvironment } =
          await import('../runtime-environments/requests/runtime-environment-transport-routing')
        const { getAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
        const response = await callRuntimeEnvironment(
          getUserDataPath?.() ?? getAppEnvironment().getPath('userData'),
          host.environmentId,
          'aiVault.exportConversationMarkdown',
          { agent: args.agent, filePath: args.filePath, sessionId: args.sessionId },
          AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
          undefined,
          undefined,
          { wake: true }
        )
        if (response.ok && typeof response.result === 'string') {
          return response.result
        }
        throw new Error('The host could not export the conversation.')
      }
      if (host?.kind !== 'local') {
        throw new Error('Session History is unavailable for this host.')
      }
      const { exportHistoryConversationMarkdown } =
        await import('../../ai-vault/transcripts/export-history-conversation-markdown')
      return exportHistoryConversationMarkdown(args)
    }
  )
}
