import { resolve } from 'node:path'
import type { ChatExportPage } from '../../shared/agent-conversations/chat-export-contract'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import { writeChatExport } from './chat-export-file'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'

export const CHAT_EXPORT_HANDLERS: Record<string, CommandHandler> = {
  'chat export': async ({ flags, client, cwd, json }) => {
    const format = getOptionalStringFlag(flags, 'format')
    if (format !== undefined && format !== 'markdown') {
      throw new RuntimeClientError('invalid_argument', '--format must be markdown.')
    }
    const id = normalizeAgentReference(getRequiredStringFlag(flags, 'chat'))
    const destination = resolve(cwd, getRequiredStringFlag(flags, 'out'))
    let response: RuntimeRpcSuccess<ChatExportPage> | undefined
    const result = await writeChatExport(
      async (request) => {
        try {
          response = await client.call<ChatExportPage>('agent.exportPage', request)
          return response.result
        } catch (error) {
          if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'This Orca host cannot export chats yet. Update Orca on that host.'
            )
          }
          throw error
        }
      },
      id,
      destination
    )
    if (!response) {
      throw new Error('The host did not return a chat export.')
    }
    printResult(
      { ...response, result },
      json,
      (value) =>
        `Exported ${value.entries} entries to ${value.path}${value.cleanupWarning ? `\nWarning: ${value.cleanupWarning}` : ''}`
    )
  }
}
