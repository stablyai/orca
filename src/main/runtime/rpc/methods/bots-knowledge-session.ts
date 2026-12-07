import { callKnowledgeSession as sessionCall } from '../../../knowledge/knowledge-session-call'
import { attachKnowledgeWorkspaceFile } from '../../../knowledge/knowledge-attach-file'
import {
  KnowledgeSessionAttachFileParams,
  KnowledgeSessionAttachParams,
  KnowledgeSessionQueryParams,
  KnowledgeSessionMutationParams,
  KnowledgeSessionRecoveryParams,
  KnowledgeSessionRememberParams,
  KnowledgeSessionSaveParams
} from '../../../../shared/rpc-contract/knowledge-params'
import { defineMethod } from '../core'

export const BOT_KNOWLEDGE_SESSION_METHODS = [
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
