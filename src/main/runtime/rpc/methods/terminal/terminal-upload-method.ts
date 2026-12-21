import { defineMethod } from '../../core'
import { rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import { TerminalUploadParams } from '../../../../../shared/rpc-contract/structured-agent-session/agent-session-attachment-params'

export const TERMINAL_UPLOAD_METHODS = [
  defineMethod({
    name: 'terminal.temporaryUpload',
    permission: 'workspace',
    share: 'not-shared',
    params: TerminalUploadParams,
    handler: async (params, ctx) => {
      if (ctx.caller?.kind !== 'paired-device') {
        throw new Error('A paired device is required')
      }
      const { handleTerminalUpload } = await import('./terminal-upload-store')
      return handleTerminalUpload(rpcCallerOperationKey(ctx.caller), params)
    }
  })
]
