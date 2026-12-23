// `agentSession.notice` (#60909) and `agentSession.turnOrigin` (#46357).

import { randomUUID } from 'node:crypto'
import {
  NoticeParams,
  TurnOriginParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-notice-params'
import {
  SilentNoticeIdempotencyConflictError,
  writeStructuredAgentSessionSilentNotice
} from '../../../../../native-chat/agent-session-wire/structured-agent-session-silent-notice'
import {
  getHostTurnOriginPublicKey,
  readSessionTurnOrigin
} from '../../../../../native-chat/agent-session-wire/turn-origin-attestation'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_NOTICE_METHODS = [
  defineMethod({
    name: 'agentSession.notice',
    permission: 'workspace',
    share: 'not-shared',
    params: NoticeParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      if (!host.deps.store.getConversation(params.sessionId)) {
        throw new Error('agent_session_identity_required')
      }
      try {
        const written = await writeStructuredAgentSessionSilentNotice(host, params.sessionId, {
          id: params.id ?? randomUUID(),
          role: 'note',
          text: params.text,
          ...(params.label ? { label: params.label } : {})
        })
        return {
          sessionId: written.sessionId,
          id: written.id,
          itemId: written.itemId,
          deduped: written.deduped
        }
      } catch (error) {
        if (error instanceof SilentNoticeIdempotencyConflictError) {
          throw new InvalidArgumentError(error.message)
        }
        throw error
      }
    }
  }),
  defineMethod({
    name: 'agentSession.turnOrigin',
    permission: 'workspace',
    share: 'not-shared',
    params: TurnOriginParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      if (!host.deps.store.getConversation(params.sessionId)) {
        throw new Error('agent_session_identity_required')
      }
      return {
        sessionId: params.sessionId,
        publicKey: getHostTurnOriginPublicKey(),
        attestation: await readSessionTurnOrigin(params.sessionId)
      }
    }
  })
]
