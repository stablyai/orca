import { findConversationExportSource } from '../../../../ai-vault/conversation-transfer/conversation-export-source'
import {
  openConversationExport,
  readConversationExport
} from '../../../../ai-vault/conversation-transfer/conversation-export'
import { ConversationImports } from '../../../../ai-vault/conversation-transfer/conversation-import'
import {
  AiVaultAppendConversationImportParams,
  AiVaultBeginConversationImportParams,
  AiVaultConversationImportIdParams,
  AiVaultExportConversationParams,
  AiVaultReadConversationExportParams
} from '#shared/rpc-contract/ai-vault/conversation-transfer-params'
import { defineMethod } from '../../core'

const imports = new ConversationImports()

export const AI_VAULT_CONVERSATION_TRANSFER_METHODS = [
  defineMethod({
    name: 'aiVault.exportConversation',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultExportConversationParams,
    handler: async (params, { runtime }) => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      const source = await findConversationExportSource(params.sessionId)
      return openConversationExport(source.agent, source.providerSessionId, source.transcriptPath)
    }
  }),
  defineMethod({
    name: 'aiVault.readConversationExport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultReadConversationExportParams,
    handler: (params) => readConversationExport(params.exportId, params.file, params.offset)
  }),
  defineMethod({
    name: 'aiVault.beginConversationImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultBeginConversationImportParams,
    handler: async ({ worktree, ...input }, { runtime }) => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      // Refuse before any byte travels when this host couldn't open the chat.
      const support = await runtime.parts.chatHost.getStructuredAgentSessionCreateSupport(
        worktree,
        input.agent,
        {
          resumesConversation: true
        }
      )
      if (!support.supported) {
        throw new Error('This host cannot open this agent’s chats. Check that it is installed.')
      }
      return imports.begin(
        input,
        await runtime.parts.chatHost.structuredResumeCheck.resolveImportTarget(
          worktree,
          input.agent
        )
      )
    }
  }),
  defineMethod({
    name: 'aiVault.appendConversationImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultAppendConversationImportParams,
    handler: async (params) => {
      await imports.append(params.uploadId, params.file, params.offset, params.bytesBase64)
      // A reply with no result is an invalid frame to a paired client.
      return { ok: true }
    }
  }),
  defineMethod({
    name: 'aiVault.commitConversationImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultConversationImportIdParams,
    handler: (params) => imports.commit(params.uploadId)
  }),
  defineMethod({
    name: 'aiVault.cancelConversationImport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultConversationImportIdParams,
    handler: async (params) => {
      await imports.cancel(params.uploadId)
      return { ok: true }
    }
  })
]
