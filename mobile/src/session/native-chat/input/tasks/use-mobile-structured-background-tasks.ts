import { useCallback, useMemo } from 'react'
import type { AgentChildRowContext } from '#shared/agent-status/presentation/agent-child-row-model'
import type { AgentSessionCancelResult } from '#shared/agent-session/agent-session-wire'
import { agentChildRowContextForSessionStream } from '#shared/agent-status/presentation/agent-child-row-stream-context'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  structuredSessionBackgroundTasksView,
  type StructuredSessionBackgroundTasksView
} from '#shared/agent-session/view/structured-session-background-tasks-view'
import { structuredSessionForegroundCommands } from '#shared/agent-session/view/structured-session-foreground-commands'
import { rowsBesideStreamedText } from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { StructuredAgentSessionMutationResult } from '../../agent-session/mobile-structured-agent-session-rpc'
import type { MobileStructuredAgentMutate } from '../../agent-session/use-mobile-structured-agent-mutation'
import { mobileStructuredHostClockOffsetMs } from '../../agent-session/mobile-structured-host-clock-offset'
import {
  useMobileBackgroundTaskStops,
  type MobileBackgroundTaskStopping
} from './use-mobile-background-task-stops'

export type MobileStructuredBackgroundTasks = {
  // Scope strip expansion and stopping state to the conversation.
  sessionKey: string
  view: StructuredSessionBackgroundTasksView
  // Treat retained rows as unverifiable off-stream; convert host timestamps with this offset.
  rowContext: AgentChildRowContext
  stop: (taskId?: string) => Promise<StructuredAgentSessionMutationResult<AgentSessionCancelResult>>
  // One stopping state for the strip and the subagent drawer's Stop.
  stopping: MobileBackgroundTaskStopping
  onStop: (taskId?: string) => void
}

export function useMobileStructuredBackgroundTasks(args: {
  sessionKey: string
  state: StructuredAgentSessionState
  turnId: string | null
  // Retained roster does not prove current liveness.
  connected: boolean
  mutate: MobileStructuredAgentMutate
}): MobileStructuredBackgroundTasks {
  const { connected, mutate, sessionKey, state, turnId } = args
  const { backgroundTasks, latestTurn } = state
  // Streamed text never changes a task, so the live rail's memo holds while a reply streams.
  const items = rowsBesideStreamedText(state.items)
  const view = useMemo(
    () =>
      structuredSessionBackgroundTasksView(
        backgroundTasks,
        turnId,
        structuredSessionForegroundCommands(backgroundTasks, { items, latestTurn })
      ),
    [backgroundTasks, items, latestTurn, turnId]
  )
  // Keep the roster through stream failure without claiming its tasks still run.
  const streamLive = connected && state.status === 'ready'
  const offsetMs = mobileStructuredHostClockOffsetMs(state.hostClock)
  const rowContext = useMemo(
    () => agentChildRowContextForSessionStream(streamLive, offsetMs),
    [streamLive, offsetMs]
  )
  const stop = useCallback(
    (taskId?: string) =>
      mutate('agentSession.cancel', 'agentSession.cancel', {
        turnId: 'background-tasks',
        scope: 'background-tasks',
        ...(taskId ? { taskId } : {})
      }),
    [mutate]
  )
  const { stopping, onStop } = useMobileBackgroundTaskStops({ sessionKey, view, stop })
  return useMemo(
    () => ({ sessionKey, view, rowContext, stop, stopping, onStop }),
    [sessionKey, view, rowContext, stop, stopping, onStop]
  )
}
