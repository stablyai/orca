import { createContext, useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { commandStopEnds } from '#shared/agent-session/view/structured-agent-session-stop-control'
import { AGENT_SESSION_COMMAND_STOP_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { runWithFinally } from '@/lib/run-with-finally'
import { translate } from '@/i18n/i18n'
import type { StructuredAgentSessionMutate } from '../../session/structured/writes/use-structured-agent-session-mutate'

/** `command`: ends that command and the agent carries on. `turn`: this agent or host can only end the turn. */
export type NativeChatCommandStop = {
  ends: 'command' | 'turn'
  isStopping: (callId: string) => boolean
  stop: (callId: string) => void
}

/** Null where nothing can be stopped: no live turn, or a chat Orca only reads. */
export const NativeChatCommandStopContext = createContext<NativeChatCommandStop | null>(null)

// Claude names a command's process about 3 seconds after the call shows.
const ATTEMPTS = 6
const ATTEMPT_GAP_MS = 1000
const SETTLE_MS = 10_000
const noop = (): void => {}
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The same identity the drawn call has (`structuredAgentSessionToolCallBlock`). */
function commandRuns(items: readonly AgentJournalRenderItem[], callId: string): boolean {
  return items.some(
    ({ body, itemId }) =>
      body.kind === 'tool-call' && body.state === 'running' && (body.callId ?? itemId) === callId
  )
}

export function useNativeChatCommandStop(input: {
  agent: string
  target: RuntimeClientTarget
  /** Reads the newest rows, so a command that ends by itself meanwhile is no failure. */
  items: () => readonly AgentJournalRenderItem[]
  mutate: StructuredAgentSessionMutate
  turnStopping: boolean
  /** Ends the whole turn; absent while nothing runs. */
  stopTurn: (() => unknown) | undefined
}): NativeChatCommandStop | null {
  const { agent, items, mutate, stopTurn, target, turnStopping } = input
  const host = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_COMMAND_STOP_RUNTIME_CAPABILITY
  )
  const ends = commandStopEnds(host, agent)
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set())
  const stopCommand = useCallback(
    async (callId: string): Promise<void> => {
      setStopping((current) => new Set(current).add(callId))
      await runWithFinally(
        async () => {
          let attempt = 0
          do {
            const result = await mutate('agentSession.cancel', 'agentSession.cancel', { callId })
            if (result === null) {
              return
            }
            if (result.cancelled) {
              // The host saw it end; only the row may lag, or stand still in a hidden chat.
              await wait(SETTLE_MS)
              return
            }
            attempt += 1
            await wait(ATTEMPT_GAP_MS)
          } while (attempt < ATTEMPTS && commandRuns(items(), callId))
          if (commandRuns(items(), callId)) {
            toast.error(
              translate(
                'components.native-chat.tool.stopCommandFailed',
                "Couldn't stop this command. Stop the agent to end it."
              )
            )
          }
        },
        () => {
          setStopping((current) => new Set([...current].filter((id) => id !== callId)))
        }
      )
    },
    [items, mutate]
  )
  const endTurn = useLatestHandler(stopTurn ?? noop)
  const offered = stopTurn !== undefined && host !== 'unknown'
  return useMemo(
    () =>
      offered
        ? {
            ends,
            isStopping: (callId) => (ends === 'command' ? stopping.has(callId) : turnStopping),
            stop: (callId) => void (ends === 'command' ? stopCommand(callId) : endTurn())
          }
        : null,
    [ends, endTurn, offered, stopCommand, stopping, turnStopping]
  )
}
