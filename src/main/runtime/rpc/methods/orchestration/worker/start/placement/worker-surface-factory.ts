import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerTabPerson } from '../../../../../../../bots/team-share/chat-tab-person'
import type { AgentLaunchSurfaceFactory } from '../../../../../../../agent-launch/agent-launch-surface-factories'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { withoutBotLaunchChoicesOffHost } from '../worker-bot-launch-defaults'
import type { RangedWorkerLaunch } from '../launch/worker-effort-range'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import type { WorkerStartInput } from '../worker-start-input'
import {
  joinWorkerStartWarnings,
  settleWorkerLaunchPreferencesForMode
} from '../launch/worker-launch-preferences'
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
  params: Pick<WorkerStartInput, 'modelFromBotChat' | 'effortFromBotChat'>
  /** The mode preflight chose; a terminal's launch is already settled for its host. */
  mode: AgentLaunchModeReceipt
  launch: RangedWorkerLaunch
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
    args.db.workerStages.recordWorkerStage({
      dispatchId: args.dispatchId,
      stage: 'terminal_creating',
      worktreeId,
      effects: args.effects
    })
  }
  return {
    createStructuredSession: async ({ worktreeId }) => {
      recordSurfaceStage(worktreeId)
      const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
      const session = await createStructuredWorkerSessionForWorktree({
        runtime: args.runtime,
        worktreeId,
        agent,
        dispatchId: args.dispatchId,
        parentPermission: args.parentPermission,
        ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
        effects: args.effects,
        person: workerTabPerson(args.runtime.parts.bots.records.list(), dispatch, worktreeId)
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
      const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
      const fallback = args.launch.inTerminal?.()
      if (fallback) {
        const { effective } = fallback.launch.receipt
        args.launch = { ...fallback.launch, receipt: { ...args.launch.receipt, effective } }
      }
      if (args.mode.mode === 'structured') {
        args.launch = await withoutBotLaunchChoicesOffHost({
          workers: args.runtime.parts.workers,
          params: args.params,
          agent,
          launch: args.launch,
          target: { worktree: `id:${worktreeId}` }
        })
      }
      let dropped: string | undefined
      if (args.launch.terminalRefusal) {
        // The chat this start chose was refused after preflight; the receipt reads the settled launch.
        const settled = settleWorkerLaunchPreferencesForMode(
          agent,
          'terminal',
          true,
          args.launch,
          undefined
        )
        args.launch = settled.launch
        dropped = settled.warning
      }
      const terminal = await createExistingWorktreeWorkerTerminal({
        runtime: args.runtime,
        worktreeId,
        agent,
        ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
        ...(startupPrompt ? { startupPrompt } : {}),
        ...(onStartupPromptCarry ? { onStartupPromptCarry } : {}),
        title: args.terminalTitle,
        effects: args.effects,
        person: workerTabPerson(args.runtime.parts.bots.records.list(), dispatch, worktreeId)
      })
      onTerminalCreation(terminal)
      const warning = joinWorkerStartWarnings(fallback?.warning, dropped, terminal.warning)
      return {
        handle: terminal.handle,
        terminalCreation: terminal,
        ...(warning ? { warning } : {})
      }
    }
  }
}
