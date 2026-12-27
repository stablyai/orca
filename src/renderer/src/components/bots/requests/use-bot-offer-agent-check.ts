// Whether the computer a bot's offer card would make its bot on can run the agent the card asks for:
// that computer's own New bot answer (bots.agentChoices), one read shared by every card there.
import type { RpcResultByMethod } from '../../../../../shared/rpc-contract/rpc-result-by-method'
import { useEffect, useState } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isBotAgent, type BotAgent } from '../../../../../shared/bot-types'
import type { ChatUnavailableReason } from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import {
  forgetSettledBotOfferRead,
  sharedBotOfferRead,
  type BotOfferReadEntry
} from '../../../../../shared/bots/requests/bot-offer-agent-read-cache'

export type BotOfferAgentAvailability =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'unavailable'; reason: ChatUnavailableReason | 'off' }

type HostAnswer = {
  agents: BotAgent[]
  unavailable: Partial<Record<string, string>>
} | null

type KeyedAnswer = { key: string; value: HostAnswer }

// Keyed by the host and, for a paired one, the machine it is paired to now: re-pairing the same
// host to another machine asks that machine.
const reads = new Map<string, BotOfferReadEntry<HostAnswer>>()

function readHostAnswer(hostId: ExecutionHostId, key: string, ready: boolean): Promise<HostAnswer> {
  return sharedBotOfferRead(
    reads,
    key,
    () =>
      callRuntimeRpc<RpcResultByMethod['bots.agentChoices']>(
        botHostTarget(hostId),
        'bots.agentChoices'
      ).then(
        (result) => ({
          agents: Array.isArray(result.agents) ? result.agents.filter(isBotAgent) : [],
          unavailable:
            typeof result.unavailable === 'object' && result.unavailable !== null
              ? Object.fromEntries(
                  Object.entries(result.unavailable).filter(
                    (entry): entry is [string, string] => typeof entry[1] === 'string'
                  )
                )
              : {}
        }),
        () => null
      ),
    (answer) => answer !== null,
    Date.now,
    ready
  )
}

type PairedMachines = readonly { id: string; runtimeId: string | null; pairingRevision?: number }[]

// One id → machine map per host catalog snapshot, shared by every card: a store write that leaves
// the catalog alone costs a lookup, and a catalog change builds the map once.
const machinesBySnapshot = new WeakMap<PairedMachines, Map<string, string>>()

/** The read's key: the host, and for a paired one the machine it is paired to now. */
function readKey(environments: PairedMachines, hostId: ExecutionHostId): string {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime') {
    return hostId
  }
  let machines = machinesBySnapshot.get(environments)
  if (!machines) {
    machines = new Map(
      environments.map((environment) => [
        environment.id,
        `${environment.runtimeId}|${environment.pairingRevision ?? 0}`
      ])
    )
    machinesBySnapshot.set(environments, machines)
  }
  return `${hostId}|${machines.get(host.environmentId) ?? ''}`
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

/** `agent` on `hostId` (null: no card asks, so nothing is read): checking until the computer
 *  answers; a failed first read is never "ready". `recheck` asks again, the shared answer still
 *  counting for its minute; a failed one is asked again at once, by a ready card after its minute. */
export function useBotOfferAgentCheck(
  hostId: ExecutionHostId,
  agent: BotAgent | null
): { check: BotOfferAgentAvailability; recheck: () => void } {
  const key = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    agent ? readKey(runtimeEnvironments, hostId) : ''
  )
  const [asked, setAsked] = useState<{ readyOn: string | null }>({ readyOn: null })
  const [answer, setAnswer] = useState<KeyedAnswer | null>(null)
  useEffect(() => {
    if (!key) {
      return
    }
    let live = true
    void readHostAnswer(hostId, key, asked.readyOn === key).then((value) => {
      if (live) {
        setAnswer((previous) => nextAnswer(agent, previous, { key, value }))
      }
    })
    return () => {
      live = false
    }
  }, [agent, hostId, key, asked])
  const check = availability(agent, key, answer)
  const recheck = (): void => {
    if (!agent) {
      return
    }
    // The computer couldn't check this agent in time: its kept answer says nothing new.
    if (check.kind === 'unavailable' && check.reason === 'check-failed' && answer) {
      forgetSettledBotOfferRead(reads, key, answer.value)
    }
    setAsked({ readyOn: check.kind === 'ready' ? key : null })
  }
  return { check, recheck }
}

/** A recheck that couldn't tell takes nothing back: `agent` stays ready until the computer says no. */
function nextAnswer(
  agent: BotAgent | null,
  previous: KeyedAnswer | null,
  next: KeyedAnswer
): KeyedAnswer {
  if (previous?.key !== next.key) {
    return next
  }
  const check = availability(agent, next.key, next)
  const couldNotTell = check.kind === 'unavailable' && check.reason === 'check-failed'
  const wasReady = availability(agent, next.key, previous).kind === 'ready'
  return previous.value === next.value || (couldNotTell && wasReady) ? previous : next
}

function availability(
  agent: BotAgent | null,
  key: string,
  answer: KeyedAnswer | null
): BotOfferAgentAvailability {
  if (!agent) {
    return { kind: 'ready' }
  }
  if (!answer || answer.key !== key) {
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
