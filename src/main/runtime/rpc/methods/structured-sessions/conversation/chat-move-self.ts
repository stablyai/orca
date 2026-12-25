import { defineMethod, InvalidArgumentError } from '../../../core'
import { ChatMoveSelfParams } from '../../../../../../shared/rpc-contract/structured-agent-session/chat-move-self-params'
import { queueSelfMove } from '../../../../../native-chat/chat-move/queue-self-move'

export const MOVE_SELF_METHOD = defineMethod({
  name: 'chat.moveSelf',
  permission: 'workspace',
  share: 'not-shared',
  params: ChatMoveSelfParams,
  handler: async (params, ctx) => {
    if (
      ctx.caller?.kind !== 'local-cli' ||
      ctx.plugin ||
      (ctx.callerScope && ctx.callerScope.kind !== 'owner')
    ) {
      throw new InvalidArgumentError('Only the local chat can request this move.')
    }
    return queueSelfMove(ctx.runtime, params)
  }
})
