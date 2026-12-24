import {
  workerSessionLaunchPreferences,
  type WorkerSessionLaunchDefaults
} from '../worker-session-launch-defaults'
import {
  structuredWorkerLaunchReceipt,
  type OrchestrationWorkerLaunchReceipt
} from '../launch/worker-launch-preferences'
import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerTabPerson } from '../../../../../../../bots/team-share/chat-tab-person'
import type { AgentLaunchSurfaceFactory } from '../../../../../../../agent-launch/agent-launch-surface-factories'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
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
  terminalTitle: string
  parentPermission?: CoordinatorChatPermission
  launch: {
    preferences?: AgentLaunchPreferences
    sessionDefaults?: WorkerSessionLaunchDefaults
    receipt: OrchestrationWorkerLaunchReceipt
  }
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
      const launchPreferences =
        args.launch.preferences ??
        workerSessionLaunchPreferences(args.launch.sessionDefaults, agent, 'structured')
      const session = await createStructuredWorkerSessionForWorktree({
        runtime: args.runtime,
        worktreeId,
        agent,
        dispatchId: args.dispatchId,
        parentPermission: args.parentPermission,
        ...(launchPreferences ? { launchPreferences } : {}),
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
      const defaults = args.launch.sessionDefaults
      const openCodeModelLaunchSupported =
        !args.launch.preferences && agent === 'opencode' && defaults?.agent === agent
          ? await args.runtime
              .probeOrchestrationOpenCodeModelLaunchSupport({
                worktree: `id:${worktreeId}`,
                model: defaults.preferences.model
              })
              .catch(() => false)
          : undefined
      const launchPreferences =
        args.launch.preferences ??
        (defaults?.agent === agent
          ? workerSessionLaunchPreferences(defaults, agent, 'terminal', {
              openCodeModelLaunchSupported,
              commandOverride: args.runtime.requireStore().getSettings().agentCmdOverrides?.[agent]
            })
          : undefined)
      const terminal = await createExistingWorktreeWorkerTerminal({
        runtime: args.runtime,
        worktreeId,
        agent,
        ...(launchPreferences ? { launchPreferences } : {}),
        ...(startupPrompt ? { startupPrompt } : {}),
        ...(onStartupPromptCarry ? { onStartupPromptCarry } : {}),
        title: args.terminalTitle,
        effects: args.effects,
        person: workerTabPerson(args.runtime.bots.list(), dispatch, worktreeId)
      })
      if (launchPreferences && !args.launch.preferences) {
        args.launch.receipt = structuredWorkerLaunchReceipt(args.launch.receipt, launchPreferences)
      }
      onTerminalCreation(terminal)
      return {
        handle: terminal.handle,
        terminalCreation: terminal,
        ...(terminal.warning ? { warning: terminal.warning } : {})
      }
    }
  }
}
