// Whether the computer a bot's offer card would make its bot on can run the agent the card asks for:
// that computer's own New bot answer (bots.agentChoices), one read shared by every card there.
import { useEffect, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { isBotAgent, type BotAgent } from '../../../../shared/bot-types'
import type { ChatUnavailableReason } from '../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import { sharedBotOfferRead } from '../../../../shared/bots/bot-offer-agent-read-cache'

export type BotOfferAgentAvailability =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'unavailable'; reason: ChatUnavailableReason | 'off' }

type HostAnswer = {
  agents: BotAgent[]
  unavailable: Partial<Record<string, string>>
} | null

const reads = new Map<ExecutionHostId, { read: Promise<HostAnswer>; settledAt: number | null }>()

function readHostAnswer(hostId: ExecutionHostId): Promise<HostAnswer> {
  return sharedBotOfferRead(
    reads,
    hostId,
    () =>
      callRuntimeRpc<{ agents?: unknown; unavailable?: unknown }>(
        botHostTarget(hostId),
        'bots.agentChoices'
      ).then(
        (result) => ({
          agents: Array.isArray(result.agents) ? result.agents.filter(isBotAgent) : [],
          unavailable:
            typeof result.unavailable === 'object' && result.unavailable !== null
              ? (result.unavailable as Partial<Record<string, string>>)
              : {}
        }),
        () => null
      ),
    (answer) => answer !== null
  )
}

const REASONS: readonly (ChatUnavailableReason | 'off')[] = [
  'check-failed',
  'not-installed',
  'ssh',
  'wsl',
  'subfolder',
  'not-on-host',
  'windows',
  'too-old',
  'off'
]

/** `agent` on `hostId`: checking until the computer answers; a failed read is never "ready". */
export function useBotOfferAgentCheck(
  hostId: ExecutionHostId,
  agent: BotAgent
): BotOfferAgentAvailability {
  const [answer, setAnswer] = useState<{ hostId: ExecutionHostId; value: HostAnswer } | null>(null)
  useEffect(() => {
    let live = true
    void readHostAnswer(hostId).then((value) => {
      if (live) {
        setAnswer({ hostId, value })
      }
    })
    return () => {
      live = false
    }
  }, [hostId])
  if (!answer || answer.hostId !== hostId) {
    return { kind: 'checking' }
  }
  if (!answer.value) {
    return { kind: 'unavailable', reason: 'check-failed' }
  }
  const said = answer.value.unavailable[agent]
  if (answer.value.agents.includes(agent) && said === undefined) {
    return { kind: 'ready' }
  }
  return {
    kind: 'unavailable',
    reason: REASONS.find((reason) => reason === said) ?? 'not-installed'
  }
}
