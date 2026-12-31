import { useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentSessionCancelResult } from '../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSubagentRoster } from '../../../../../shared/agent-session/view/structured-agent-session-subagent-roster'
import type { StructuredSessionBackgroundTasksView } from '../../../../../shared/agent-session/view/structured-session-background-tasks-view'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import {
  codexPrimaryCommandTaskId,
  type StructuredSessionRunningCommand,
  type StructuredSessionRunningCommands
} from '#shared/agent-session/view/structured-session-foreground-commands'
import { useForegroundCommandPresence } from '../tools/tasks/use-foreground-command-presence'
import { NativeChatStructuredSessionStatus } from '../tools/tasks/NativeChatStructuredSessionStatus'
import { useStructuredSessionTaskStop } from '../tools/tasks/use-structured-session-task-stop'
import { useWorkerDockColdSeed } from '@/runtime/native-chat/orchestration/worker-dock-feed'
import { NativeChatStructuredDock } from './NativeChatStructuredDock'
import { useNativeChatOpenSubagent } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { NativeChatStructuredSubagentStop } from './NativeChatStructuredSubagentStop'
import { NativeChatSubagentSheetPromptSlot } from './NativeChatSubagentSheetLayer'
import { nativeChatWorkerApprovalParty } from '../worker-approvals/NativeChatWorkerApprovals'

const NO_COMMANDS: readonly StructuredSessionRunningCommand[] = []

/** A structured chat's agents strip and its subagent sheet, which share the strip's one Stop. */
export function useStructuredNativeChatSubagents({
  sessionId,
  target,
  paneKey,
  isVisible,
  controller
}: {
  sessionId: string
  target: RuntimeClientTarget
  paneKey: string
  isVisible: boolean
  controller: {
    subagentRoster?: StructuredAgentSubagentRoster
    backgroundTasks: StructuredSessionBackgroundTasksView
    runningCommands: StructuredSessionRunningCommands
    turnId: string | null
    stopBackgroundTask: (taskId?: string) => Promise<AgentSessionCancelResult | null>
    prompts: readonly StructuredPromptItem[]
    epoch: string | null
    contextClear: { clears: number }
  }
}) {
  const openId = useNativeChatOpenSubagent(paneKey)?.agentId ?? null
  const stop = useStructuredSessionTaskStop(sessionId, controller)
  const prompt = controller.prompts[0]
  const background = controller.backgroundTasks
  useWorkerDockColdSeed(target, sessionId, isVisible, background.workerDock)
  // A command awaiting the user's approval is journaled as running before it starts.
  const approving = controller.prompts.some((item) => !item.agentId)
  const commands = useForegroundCommandPresence(
    approving ? NO_COMMANDS : controller.runningCommands.running,
    {
      live: controller.turnId !== null && !approving,
      visible: isVisible,
      movedToBackground: (id) =>
        controller.runningCommands.moved.has(id) ||
        [
          ...background.tasks.map((task) => task.id),
          ...(background.children ?? []).map((child) => child.providerId)
        ].some((listed) => listed === id || listed === codexPrimaryCommandTaskId(id))
    }
  )
  const hasWork = Boolean(
    commands.length ||
    background.workerDock?.open ||
    background.tasks.length ||
    background.children?.length ||
    background.finishedRuns?.length ||
    background.incomplete
  )
  const strip = (
    <NativeChatStructuredSessionStatus
      sessionId={sessionId}
      target={target}
      paneKey={paneKey}
      isVisible={isVisible}
      backgroundTasks={controller.backgroundTasks}
      foregroundCommands={commands}
      stop={stop}
      currentAgentId={openId}
    />
  )
  const { children, finishedRuns } = background
  const views = useMemo(
    () => [...(children ?? []), ...(finishedRuns ?? [])],
    [children, finishedRuns]
  )
  const party = nativeChatWorkerApprovalParty({ sessionId })
  const chip = isVisible ? (
    <NativeChatStructuredDock
      part="chip"
      hasWork={hasWork}
      strip={strip}
      target={target}
      party={party}
      isVisible={isVisible}
    />
  ) : null
  const approvals = isVisible ? (
    <NativeChatStructuredDock
      part="approvals"
      hasWork={hasWork}
      strip={strip}
      target={target}
      party={party}
      isVisible={isVisible}
    />
  ) : null
  return {
    layer: {
      paneKey,
      // A rewind or a /clear replaces the conversation, which closes the sheet like a new session. Unknown while a
      // remounted chat reads its epoch again, which is no replacement.
      sessionKey:
        controller.epoch === null
          ? null
          : `${sessionId}:${controller.epoch}:${controller.contextClear.clears}`,
      stop:
        openId === null ? undefined : (
          <NativeChatStructuredSubagentStop
            agentId={openId}
            paneKey={paneKey}
            backgroundTasks={controller.backgroundTasks}
            stop={stop}
          />
        ),
      waiting: prompt === undefined ? undefined : (prompt.agentId ?? null)
    },
    /** Where an opened workflow agent is read from. */
    workflowAgents: { sessionId, target, views },
    /** Draws the chat's prompt card in the open subagent's sheet when that subagent is the one waiting. */
    promptSlot: (card: React.ReactNode) => (
      <NativeChatSubagentSheetPromptSlot agentId={prompt?.agentId}>
        {card}
      </NativeChatSubagentSheetPromptSlot>
    ),
    /** The worker chip, for the transcript's end. */
    chip,
    /** Workers' open prompts, for the dock above the composer. */
    dock: approvals
  }
}
