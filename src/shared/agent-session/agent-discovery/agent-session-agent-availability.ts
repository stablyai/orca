/**
 * `agentSession.subscribeAvailability`: the health of this host's installed agents, from each
 * agent's location rule and installed-release check on the host itself, not in any workspace.
 * Every frame is the complete snapshot and replaces the one before. Published only by hosts
 * advertising the availability capability; `agentSession.agents` stays the static list.
 */

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isStructuredAgentId } from '../lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { openEnum } from '../../validation/zod-salvage'
import { managedRuntimeRetired } from '../../agent-launch/installation/managed-runtime-install'

export const AGENT_SESSION_AVAILABILITY_METHOD = 'agentSession.subscribeAvailability'

/** Whether the program a chat start runs is on this host: `installable` is absent but Orca can
 *  download it; `unknown` depends on the workspace or could not be read. Older hosts omit it. */
export type AgentSessionChatProgram = 'available' | 'installable' | 'missing' | 'unknown'

/** `refused` carries the reason (`agent`: this host cannot run its chat; `windows`: the agent has
 *  no chat on a Windows host; `too-old`: the installed CLI is older than chats need); `unknown` is
 *  a check that could not answer, never a refusal. */
export type AgentSessionAgentAvailability = (
  | { agent: string; state: 'available' }
  | { agent: string; state: 'refused'; reason?: string }
  | { agent: string; state: 'unknown' }
) & { chatProgram?: AgentSessionChatProgram }

export type AgentSessionAvailabilityFrame = {
  type: 'availability'
  agents: AgentSessionAgentAvailability[]
  /** Set on an early snapshot whose installed agents are known but whose `--version` checks are
   *  still running; a later snapshot replaces it. Older hosts omit it. */
  versionsPending?: true
}

const MAX_AGENTS = 128

const rowSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().refine(isStructuredAgentId),
    // A state this build does not know claims nothing.
    state: openEnum(['available', 'refused', 'unknown'] as const, 'unknown'),
    reason: z.string().max(64).optional(),
    chatProgram: openEnum(['available', 'installable', 'missing', 'unknown'] as const, 'unknown')
      .optional()
      .catch(undefined)
  })
)

/** One frame's answers by agent, or null when the frame is not an availability frame. */
export function decodeAgentSessionAvailabilityFrame(
  value: unknown
): ReadonlyMap<string, AgentSessionAgentAvailability> | null {
  if (typeof value !== 'object' || value === null || !('type' in value) || !('agents' in value)) {
    return null
  }
  if (value.type !== 'availability' || !Array.isArray(value.agents)) {
    return null
  }
  const byAgent = new Map<string, AgentSessionAgentAvailability>()
  for (const row of value.agents.slice(0, MAX_AGENTS)) {
    const parsed = rowSchema.safeParse(row)
    if (!parsed.success || byAgent.has(parsed.data.agent)) {
      continue
    }
    const { agent, state, reason, chatProgram } = parsed.data
    const program = !chatProgram
      ? {}
      : {
          chatProgram:
            chatProgram === 'installable' && managedRuntimeRetired(agent) ? 'missing' : chatProgram
        }
    byAgent.set(
      agent,
      state === 'refused'
        ? { agent, state, ...(reason ? { reason } : {}), ...program }
        : { agent, state, ...program }
    )
  }
  return byAgent
}

/** Whether an availability frame is an early snapshot still waiting for `--version` checks. */
export function agentSessionAvailabilityVersionsPending(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    'versionsPending' in value &&
    value.versionsPending === true
  )
}
