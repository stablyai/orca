import { callKnowledgeSession as sessionCall } from '../../../knowledge/knowledge-session-call'
import { attachKnowledgeWorkspaceFile } from '../../../knowledge/knowledge-attach-file'
import {
  AgentMemoryReadParams,
  AgentMemorySearchParams,
  AgentMemoryStatusParams,
  KnowledgeSessionAttachFileParams,
  KnowledgeSessionAttachParams,
  KnowledgeSessionQueryParams,
  KnowledgeSessionMutationParams,
  KnowledgeSessionRecoveryParams,
  KnowledgeSessionRelinkParams,
  KnowledgeSessionRememberParams,
  KnowledgeSessionSaveParams
} from '../../../../shared/rpc-contract/knowledge-params'
import { defineMethod } from '../core'

export const BOT_KNOWLEDGE_SESSION_METHODS = [
  defineMethod({
    name: 'bots.knowledge.sessionRelink',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionRelinkParams,
    handler: async ({ input }, context) => sessionCall(context, { operation: 'relink', input })
  }),
  defineMethod({
    name: 'memory.search',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentMemorySearchParams,
    handler: async ({ input }, context) =>
      sessionCall(context, { operation: 'query', input: { ...input, operation: 'memory_search' } })
  }),
  defineMethod({
    name: 'memory.read',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentMemoryReadParams,
    handler: async ({ input }, context) =>
      sessionCall(context, { operation: 'query', input: { ...input, operation: 'memory_read' } })
  }),
  defineMethod({
    name: 'memory.status',
    permission: 'workspace',
    share: 'not-shared',
    params: AgentMemoryStatusParams,
    handler: async (_params, context) =>
      sessionCall(context, { operation: 'query', input: { operation: 'memory_status' } })
  }),
  defineMethod({
    name: 'bots.knowledge.sessionAttachFile',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionAttachFileParams,
    handler: async ({ input }, context) => attachKnowledgeWorkspaceFile(input, context)
  }),
  defineMethod({
    name: 'bots.knowledge.sessionAttach',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionAttachParams,
    handler: async ({ input }, context) => sessionCall(context, { operation: 'attach', input })
  }),
  defineMethod({
    name: 'bots.knowledge.sessionMutation',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionMutationParams,
    handler: async ({ input }, context) => {
      return sessionCall(context, { operation: 'mutate', input })
    }
  }),
  defineMethod({
    name: 'bots.knowledge.sessionRecovery',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionRecoveryParams,
    handler: async ({ input }, context) => {
      return sessionCall(context, { operation: 'recover', input })
    }
  }),
  defineMethod({
    name: 'bots.knowledge.sessionRemember',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionRememberParams,
    handler: async ({ input }, context) => {
      return sessionCall(context, { operation: 'remember', input })
    }
  }),
  defineMethod({
    name: 'bots.knowledge.sessionQuery',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionQueryParams,
    handler: async ({ input }, context) => {
      return sessionCall(context, { operation: 'query', input })
    }
  }),
  defineMethod({
    name: 'bots.knowledge.sessionSave',
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeSessionSaveParams,
    handler: async ({ input }, context) => {
      return sessionCall(context, { operation: 'savePage', input })
    }
  })
]
