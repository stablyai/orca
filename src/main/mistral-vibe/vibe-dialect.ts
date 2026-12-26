import type { AcpDialect } from '../acp/acp-dialects/acp-dialect'
import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'
import { readAcpSessionEvent } from '../acp/protocol/acp-session-events'
import {
  vibeObject,
  vibeString,
  vibeNumber
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { z } from 'zod'
import { ACP_EXTENSION_SESSION_STEERING } from '../acp/acp-dialects/acp-steering-dialect'

export const VIBE_DIALECT: AcpDialect = {
  messageSnapshots: true,
  withheldCommands: ['clear', 'new', 'resume', 'fork'],
  sessionSteering: { ...ACP_EXTENSION_SESSION_STEERING, supported: () => true },
  injectedPromptIdentity: true,
  childSessionStop: { supported: () => true },
  reactiveWakeups: true,
  clientCapabilities: { elicitation: { form: {} } },
  notification(method, value) {
    if (!method.startsWith('_vibe/')) {
      return undefined
    }
    const params = vibeObject(value)
    if (method === '_vibe/goal') {
      if (params.goal === null) {
        return { disposition: 'map', threadGoal: { goal: null } }
      }
      const goal = vibeObject(params.goal)
      const status = z
        .enum(['active', 'paused', 'blocked', 'complete', 'budgetLimited', 'usageLimited'])
        .parse(
          goal.status === 'budget_limited'
            ? 'budgetLimited'
            : goal.status === 'usage_limited'
              ? 'usageLimited'
              : goal.status
        )
      return {
        disposition: 'map',
        threadGoal: {
          goal: {
            id: vibeString(goal.goalId),
            objective: vibeString(goal.objective),
            status,
            tokenBudget: goal.tokenBudget == null ? null : vibeNumber(goal.tokenBudget),
            tokensUsed: vibeNumber(goal.tokensUsed),
            timeUsedSeconds: vibeNumber(goal.timeUsedSeconds)
          }
        }
      }
    }
    if (method === '_vibe/turn') {
      return {
        disposition: 'map',
        turn: vibeString(params.turn),
        ...(params.started ? { started: true } : {}),
        ...(params.end
          ? {
              end: {
                stopReason: vibeString(params.stopReason ?? 'end_turn'),
                ...(params.failureDetail ? { failureDetail: vibeString(params.failureDetail) } : {})
              }
            }
          : {})
      }
    }
    if (method === '_vibe/child') {
      const statuses: Record<string, NativeChatSubagentState> = {
        running: 'working',
        busy: 'working',
        blocked: 'idle',
        idle: 'idle',
        completed: 'completed',
        failed: 'failed',
        interrupted: 'stopped',
        stopped: 'stopped',
        waiting: 'idle'
      }
      const event = params.update ? readAcpSessionEvent(params.update) : undefined
      const parent =
        typeof params.parentAgentId === 'string' && params.parentAgentId !== params.rootSessionId
          ? params.parentAgentId
          : undefined
      return {
        disposition: 'map',
        child: {
          rootSessionId: vibeString(params.rootSessionId),
          agentId: vibeString(params.agentId),
          ...(parent ? { parentAgentId: parent } : {}),
          ...(params.started ? { started: true } : {}),
          ...(params.error ? { error: vibeString(params.error) } : {}),
          ...(params.label ? { label: vibeString(params.label) } : {}),
          ...(params.state && statuses[String(params.state)]
            ? { state: statuses[String(params.state)] }
            : {}),
          ...(params.tokens === undefined ? {} : { tokens: vibeNumber(params.tokens) }),
          ...(event?.kind === 'known' ? { update: event.notification } : {})
        }
      }
    }
    return { disposition: 'ignore' }
  }
}
