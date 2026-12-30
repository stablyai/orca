// ArkLoop reports each subagent as a child session in OpenCode's shape once the client opts in.

import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CODEX_COLLAB_ROW_AGENTS_KEY } from '#shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialectNotification } from './acp-dialect'
import { openCodeChildUpdate } from './opencode-child-sessions'

export const ARKLOOP_CHILD_SESSION_CAPABILITY = 'ark-loop/child-sessions'
const CHILD_UPDATE_METHOD = 'ark-loop/session/child_update'
const AGENT_TURN_METHOD = 'ark-loop/session/agent_turn'

const idSchema = lazyZodSchema(() => z.string().trim().min(1))
const usageSchema = lazyZodSchema(() =>
  z.looseObject({
    type: z.literal('usage'),
    rootSessionId: idSchema,
    childSessionId: idSchema,
    tokens: z.number().int().nonnegative().safe()
  })
)
const agentTurnSchema = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.looseObject({ type: z.literal('started'), turnId: idSchema }),
    z.looseObject({
      type: z.literal('ended'),
      turnId: idSchema,
      stopReason: z.string(),
      error: z.string().optional().catch(undefined)
    })
  ])
)

/** The turn ArkLoop starts itself when a subagent hands back its result; it says when it ends. */
function agentTurnNotification(params: unknown): AcpDialectNotification {
  const parsed = agentTurnSchema.safeParse(params)
  if (!parsed.success) {
    return { disposition: 'ignore' }
  }
  const turn = parsed.data
  return turn.type === 'started'
    ? { disposition: 'map', turn: turn.turnId, started: true }
    : {
        disposition: 'map',
        turn: turn.turnId,
        end: {
          stopReason: turn.stopReason,
          ...(turn.error ? { failureDetail: turn.error } : {})
        }
      }
}

export function arkLoopNotification(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  const canonical = method.replace(/^_/, '')
  if (canonical === AGENT_TURN_METHOD) {
    return agentTurnNotification(params)
  }
  if (canonical !== CHILD_UPDATE_METHOD) {
    return undefined
  }
  const usage = usageSchema.safeParse(params)
  return usage.success
    ? {
        disposition: 'map',
        child: {
          rootSessionId: usage.data.rootSessionId,
          agentId: usage.data.childSessionId,
          tokens: usage.data.tokens
        }
      }
    : openCodeChildUpdate('opencode/session/child_update', params)
}

const CHILD_CALL_ID = /^(sthr-[^:]+):/

/** A subagent's call ids carry its own id, so its approval cards name who is asking. */
export function arkLoopChildToolAgentId(_sessionId: string, callId: string): string | undefined {
  return CHILD_CALL_ID.exec(callId)?.[1]
}

const spawnInputSchema = lazyZodSchema(() => z.looseObject({ message: z.string() }))
const spawnResultSchema = lazyZodSchema(() => z.looseObject({ thread_id: idSchema }))

function parsedJson(text: unknown): unknown {
  try {
    return typeof text === 'string' ? JSON.parse(text) : undefined
  } catch {
    return undefined
  }
}

/** Names the started subagent on its spawn row, as Codex's rows do, so its view opens with the task. */
export function arkLoopSpawnCall(update: ToolCallUpdate): ToolCallUpdate {
  if (update.name !== 'spawn_agent') {
    return update
  }
  const input = spawnInputSchema.safeParse(update.rawInput)
  const result = spawnResultSchema.safeParse(parsedJson(update.rawOutput))
  return input.success && result.success
    ? {
        ...update,
        rawInput: {
          ...input.data,
          prompt: input.data.message,
          [CODEX_COLLAB_ROW_AGENTS_KEY]: [result.data.thread_id]
        }
      }
    : update
}
