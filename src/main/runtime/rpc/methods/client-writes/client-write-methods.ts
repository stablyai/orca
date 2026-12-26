import { ClientWriteAnswer } from '#shared/rpc-contract/client-writes/client-write-params'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import { defineMethod } from '../../core'
import { readClientWriteAnswer, toldClientWriteRefusals } from './client-write-answers'

export const CLIENT_WRITE_METHODS = [
  defineMethod({
    name: 'clientWrite.answer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ClientWriteAnswer,
    handler: async (params, context) => {
      const answer = readClientWriteAnswer(params.method, params.clientWriteId, context)
      if (answer === undefined) {
        throw Object.assign(new Error('This host does not know that write.'), {
          code: RETRY_NOT_REPLAYABLE_CODE
        })
      }
      try {
        return await answer
      } catch (refusal) {
        if (refusal instanceof Error) {
          toldClientWriteRefusals.add(refusal)
        }
        throw refusal
      }
    }
  })
]
