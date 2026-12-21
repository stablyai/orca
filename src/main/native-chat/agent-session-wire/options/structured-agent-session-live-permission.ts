import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { structuredAgentSessionImmediatePermission } from './structured-agent-session-launch-permission'
import {
  claimStructuredAgentSessionPermissionPick,
  syncStructuredAgentSessionPermissionNotice
} from './structured-agent-session-permission-notice'

/** Hands the chat's saved mode to its running agent; one that cannot switch takes it with the next
 *  send and leaves a turn notice while a reply runs. `unless`: the mode the agent already runs
 *  (a child just ready gets only a newer pick). */
export function applyStructuredAgentSessionPermissionPick(
  context: Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions'> &
    Partial<Pick<StructuredAgentSessionMutationContext, 'trackProviderOperation'>>,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'fence' | 'publish' | 'logger'>,
  unless?: AgentChatPermissionChoice
): void {
  const { sessionId, fence } = ctx
  const { adapter, store } = context.deps
  const session = context.sessions.get(sessionId)
  const child = session?.child
  const record = store.getRecord(sessionId)
  const mode = record ? structuredAgentSessionImmediatePermission(context.deps, record) : null
  // No child yet (an acquisition the host hasn't published) counts as starting too.
  if (mode && (!child || (child.phase === 'starting' && child.fence === fence && !child.close))) {
    if (session) {
      session.permissionPickedAtFence = fence
    }
    adapter.permissionPickedWhileStarting?.({ sessionId, mode })
    return
  }
  if (
    !session ||
    !mode ||
    mode === unless ||
    child?.phase !== 'ready' ||
    child.close ||
    child.fence !== fence
  ) {
    return
  }
  const pickSequence = claimStructuredAgentSessionPermissionPick(session.journal)
  const applying = (
    adapter.applyPermissionMode
      ? adapter.applyPermissionMode({ sessionId, fence, mode }).then(
          () => {
            ctx.publish()
            return false
          },
          (error: unknown) => {
            ctx.logger.warn('applying a permission pick to the running agent failed', {
              scope: 'live-permission',
              sessionId,
              error
            })
            ctx.publish()
            return true
          }
        )
      : Promise.resolve(false)
  ).then((applyFailed) =>
    syncStructuredAgentSessionPermissionNotice(context, {
      sessionId,
      journal: session.journal,
      fence,
      mode,
      pickSequence,
      applyFailed,
      logger: ctx.logger
    })
  )
  context.trackProviderOperation?.(applying)
}
