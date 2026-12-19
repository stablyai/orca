import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionChangeOrigin } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { LaunchOptionsStageTarget } from '../../../runtime/agent-session/records/agent-session-record-options'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { stageTargetOnRecord } from '../operations/structured-agent-session-target-selection'

export type LaunchOptionsContext = StructuredAgentSessionMutationContext & {
  publishRecordNotes: (sessionId: string) => void
}
export type LaunchOptionsInput = {
  provider: string
  options: Readonly<Record<string, string>>
  previousOptions?: Readonly<Record<string, string>>
  changedBy?: AgentSessionChangeOrigin
  stageTargets?: readonly LaunchOptionsStageTarget[]
  acceptsRecord?: (record: AgentSessionRecord) => boolean
}

export const readEligibleRecord = (
  store: LaunchOptionsContext['deps']['store'],
  id: string,
  input: LaunchOptionsInput
) => {
  if (store.deletedChats.hasSession(id) || store.isSessionUnreadable(id)) {
    return null
  }
  const record = store.getRecord(id)
  return record?.provider === input.provider && input.acceptsRecord?.(record) !== false
    ? record
    : null
}

export async function stageBotLaunchTargets(
  ctx: LaunchOptionsContext,
  targets: readonly LaunchOptionsStageTarget[] | undefined,
  changedBy?: AgentSessionChangeOrigin
): Promise<void> {
  const warn = (m: string, sessionId: string, error: unknown) =>
    ctx.deps.logger.warn(m, { scope: 'bot-launch-sync', sessionId, error })
  for (const e of targets ?? []) {
    const o = {
      publish: () => ctx.publishRecordNotes(e.sessionId),
      botSync: true as const,
      groupSourceOptions: e.groupSourceOptions
    }
    await ctx
      .serialize(e.sessionId, async () => {
        const res = await stageTargetOnRecord(ctx, e.sessionId, e.targetSelection, changedBy, o)
        if (!res.ok) {
          warn('staging bot target refused', e.sessionId, res.refusal)
        }
      })
      .catch((err: unknown) => warn('staging bot target failed', e.sessionId, err))
  }
}
