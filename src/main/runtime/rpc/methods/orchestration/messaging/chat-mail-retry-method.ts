import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { isPersonCaller } from '../access/worker-approval-access'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { ChatMailRetryParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'

export const ORCHESTRATION_CHAT_MAIL_RETRY_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatMailRetry',
    // The person's Retry, as the worker dock's Stop: the orca CLI, agents and paired Orcas are refused.
    access: {
      kind: 'writes',
      targets: { sessionId: 'session' },
      rule: ({ ctx }) => {
        if (!isPersonCaller(ctx)) {
          throw new OrchestrationError('owner_required', 'Use Orca to retry this mail.')
        }
      }
    },
    permission: 'workspace',
    share: 'not-shared',
    params: ChatMailRetryParams,
    handler: async ({ sessionId }, { runtime }) => ({
      attempted: await runtime.retryStructuredSessionMail(sessionId)
    })
  })
]
