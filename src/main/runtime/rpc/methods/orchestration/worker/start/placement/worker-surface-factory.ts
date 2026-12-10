import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerTabPerson } from '../../../../../../../bots/team-share/chat-tab-person'
import type { AgentLaunchSurfaceFactory } from '../../../../../../../agent-launch/agent-launch-surface-factories'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  createWorkerLaunchReceipt,
  formatDroppedInheritedLaunchWarning
} from '../launch/worker-launch-preferences'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import {
  resolveBotTerminalLaunchPreferences,
  type BotTerminalLaunchResolution
} from '../worker-bot-launch-defaults'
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
  params?: Pick<WorkerStartInput, 'botSeedOptions'>
  createsWorktree?: boolean
  openCodeModelLaunchSupported?: boolean
  onBotTerminalLaunch?: (resolved: BotTerminalLaunchResolution) => void
  launch: { preferences?: AgentLaunchPreferences }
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
        ...(args.params?.botSeedOptions ? { botSeedOptions: args.params.botSeedOptions } : {}),
        ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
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
      const seedModel = args.params?.botSeedOptions?.model
      let openCodeSupported = args.openCodeModelLaunchSupported
      let openCodeDropWarning: string | undefined
      if (!args.launch.preferences && seedModel && agent === 'opencode' && !args.createsWorktree) {
        try {
          openCodeSupported = await args.runtime.probeOrchestrationOpenCodeModelLaunchSupport({
            worktree: `id:${worktreeId}`,
            model: seedModel
          })
        } catch (error) {
          if (error instanceof OrchestrationError && error.code === 'capability_unsupported') {
            openCodeDropWarning = formatDroppedInheritedLaunchWarning(
              args.params?.botSeedOptions ?? {},
              error.message,
              'bot'
            )
          } else {
            throw error
          }
        }
      }
      const botTerminal =
        !args.launch.preferences && args.params?.botSeedOptions
          ? openCodeDropWarning
            ? {
                preferences: undefined,
                receipt: createWorkerLaunchReceipt({ agent }),
                warning: openCodeDropWarning
              }
            : resolveBotTerminalLaunchPreferences({
                agent,
                createsWorktree: Boolean(args.createsWorktree),
                openCodeModelLaunchSupported: openCodeSupported,
                botSeedOptions: args.params.botSeedOptions
              })
          : undefined
      if (botTerminal) {
        args.onBotTerminalLaunch?.(botTerminal)
      }
      const launchPreferences = args.launch.preferences ?? botTerminal?.preferences
      const dispatch = args.db.getDispatchContextById(args.dispatchId)
      const terminal = await createExistingWorktreeWorkerTerminal({
        runtime: args.runtime,
        worktreeId,
        agent,
        ...(launchPreferences ? { launchPreferences } : {}),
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
