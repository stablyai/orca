import type {
  KnowledgeSessionContext,
  KnowledgeTurnContext
} from '../knowledge/knowledge-session-context'
import type { BotTurnContext } from './bot-turn-context-types'
import type { StructuredAgentSessionTurnContextPlan } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'

function withKnowledge(
  plan: StructuredAgentSessionTurnContextPlan | null,
  knowledge: KnowledgeTurnContext | null
): StructuredAgentSessionTurnContextPlan | null {
  if (!knowledge) {
    return plan
  }
  return plan
    ? {
        ...plan,
        text: `${knowledge.text}\n\n${plan.text}`,
        given: (receipt) => {
          plan.given(receipt)
          knowledge.given()
        }
      }
    : { text: knowledge.text, given: () => knowledge.given() }
}

export function withKnowledgeTurnContext(
  context: BotTurnContext,
  knowledge?: KnowledgeSessionContext
): BotTurnContext {
  if (!knowledge) {
    return context
  }
  return {
    ...context,
    commandInput: knowledge.commandInput,
    automaticMemoryFlushEnabled: knowledge.automaticMemoryFlushEnabled,
    automaticMemoryFlush: knowledge.automaticMemoryFlush,
    plan: async (sessionId, message, held, clientMessageId) => {
      const plan = await context.plan(sessionId, message, held, clientMessageId)
      return withKnowledge(plan, await knowledge.turn(sessionId, message))
    },
    launchUpdate: async (sessionId, message, held) => {
      const plan = (await context.launchUpdate?.(sessionId, message, held)) ?? null
      return withKnowledge(plan, await knowledge.turn(sessionId, message))
    }
  }
}
