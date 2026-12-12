import { defineLayoutWriteMethod } from '../../../layout-write-method'
import { MoveParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-move-params'
import { moveOrcaChat } from '../../../../../native-chat/chat-move/orca-chat-move'
import { ownerOnly } from '../../bots/access/caller-gates'
import { requireStructuredCapability } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_MOVE_METHOD = defineLayoutWriteMethod({
  // Files a closed chat under another project on this host; its journal and transcript stay.
  name: 'agentSession.move',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: MoveParams,
  handler: async (params, ctx) => {
    requireStructuredCapability(ctx)
    ownerOnly(ctx, 'Only the owner moves chats, in Orca.')
    return moveOrcaChat(ctx.runtime, params.sessionId, params.worktree, {
      closeOpen: params.closeOpen
    })
  }
})
