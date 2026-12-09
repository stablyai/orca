import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerTabPerson } from '../../../../../../../bots/team-share/chat-tab-person'
import type { AgentLaunchSurfaceFactory } from '../../../../../../../agent-launch/agent-launch-surface-factories'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import type { WorkerStartInput } from '../worker-start-input'
import {
  createExistingWorktreeWorkerTerminal,
  createStructuredWorkerSessionForWorktree,
  type WorkerEffect
} from './worker-placement-topology'

export type WorkerStructuredSession = Awaited<
  ReturnType<typeof createStructuredWorkerSessionForWorktree>
>

type WorkerSurfaceFactoryArgs = {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
  taskId: string
  parentPermission?: CoordinatorChatPermission
  launch: { preferences?: AgentLaunchPreferences }
  params?: Pick<WorkerStartInput, 'botWorkerLaunchOptions'>
  effects: WorkerEffect[]
}

/** Create worker-specific background chat/redrive/mailbox or worker-task terminal without moving the sidebar. */
export function workerSurfaceFactory(
  args: WorkerSurfaceFactoryArgs,
  agent: TuiAgent,
  onTerminalCreation: (terminal: RuntimeTerminalCreate) => void,
  onStructuredSession: (session: WorkerStructuredSession) => void,
  startupPrompt: string | undefined,
  onStartupPromptCarry: ((carried: boolean) => void) | undefined
): AgentLaunchSurfaceFactory {
  const recordSurfaceStage = (worktreeId: string): void => {
    args.db.recordWorkerStage({
      dispatchId: args.dispatchId,
      stage: 'terminal_creating',
      worktreeId,
      effects: args.effects
    })
  }
  return {
    createStructuredSession: async ({ worktreeId }) => {
      recordSurfaceStage(worktreeId)
      const dispatch = args.db.getDispatchContextById(args.dispatchId)
      const session = await createStructuredWorkerSessionForWorktree({
        runtime: args.runtime,
        worktreeId,
        agent,
        dispatchId: args.dispatchId,
        parentPermission: args.parentPermission,
        ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
        ...(args.params?.botWorkerLaunchOptions
          ? { botWorkerLaunchOptions: args.params.botWorkerLaunchOptions }
          : {}),
        effects: args.effects,
        person: workerTabPerson(args.runtime.bots.list(), dispatch, worktreeId)
      })
      onStructuredSession(session)
      return {
        sessionId: session.identity.sessionId,
        handle: session.identity.handle,
        fence: session.fence
      }
    },
    createTerminalAgent: async ({ worktreeId }) => {
      recordSurfaceStage(worktreeId)
      const dispatch = args.db.getDispatchContextById(args.dispatchId)
      const terminal = await createExistingWorktreeWorkerTerminal({
        runtime: args.runtime,
        worktreeId,
        agent,
        ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
        ...(args.params?.botWorkerLaunchOptions
          ? { botWorkerLaunchOptions: args.params.botWorkerLaunchOptions }
          : {}),
        ...(startupPrompt ? { startupPrompt } : {}),
        ...(onStartupPromptCarry ? { onStartupPromptCarry } : {}),
        taskId: args.taskId,
        effects: args.effects,
        person: workerTabPerson(args.runtime.bots.list(), dispatch, worktreeId)
      })
      onTerminalCreation(terminal)
      return {
        handle: terminal.handle,
        terminalCreation: terminal,
        ...(terminal.warning ? { warning: terminal.warning } : {})
      }
    }
  }
}
