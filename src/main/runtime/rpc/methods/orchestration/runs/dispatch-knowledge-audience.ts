import { readKnowledgeSessionFlush } from '../../../../../knowledge/knowledge-session-flush-source'
import { startingDispatchCreator } from './dispatch-creator'
import type { DispatchCreator } from '../../../../orchestration/db/dispatch-depth'
import type { RpcCallerScope } from '../../../callers/rpc-caller-scope'
import type { KnowledgeDelegation } from '../../../../../../shared/knowledge/knowledge-delegation'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { readKnowledgeBotSessionDelegation } from '../../../../../knowledge/knowledge-bot-session-delegation'

export async function captureDispatchKnowledgeAudience(
  runtime: OrcaRuntimeService,
  caller: OrchestrationEntryCaller | undefined
): Promise<KnowledgeDelegation | undefined> {
  const session = sessionCallerOf(caller)
  return session
    ? ((await readKnowledgeBotSessionDelegation(runtime, session.sessionId)) ?? undefined)
    : undefined
}

export async function knowledgeDispatchCreator(
  runtime: OrcaRuntimeService,
  handle: string | undefined,
  context: { callerSession?: OrchestrationEntryCaller; callerScope?: RpcCallerScope }
): Promise<DispatchCreator> {
  const knowledgeAudience = await captureDispatchKnowledgeAudience(runtime, context.callerSession)
  const session = sessionCallerOf(context.callerSession)
  const flush = session ? await readKnowledgeSessionFlush(runtime, session.sessionId) : null
  return {
    ...startingDispatchCreator(runtime, handle, context.callerSession, context.callerScope),
    knowledgeAudience,
    ...(flush ? { knowledgeMemoryFlush: { flushId: flush.flushId } } : {})
  }
}
