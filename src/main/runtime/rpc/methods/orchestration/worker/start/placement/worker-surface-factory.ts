import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { workerTabPerson } from '../../../../../../../bots/team-share/chat-tab-person'
import type { AgentLaunchSurfaceFactory } from '../../../../../../../agent-launch/agent-launch-surface-factories'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { worksAwayFromComputersGitHub } from '../../../../../../../bots/github/worker-without-github'
import { cannotKeepGitHubApart } from '../../../../../../orchestration/workers/launch/worker-without-github-mark'
import { withoutBotLaunchChoicesOffHost } from '../worker-bot-launch-defaults'
import type { CoordinatorChatPermission } from '../worker-chat-permission'
import type { WorkerStartInput } from '../worker-start-input'
import {
  joinWorkerStartWarnings,
  settleWorkerLaunchPreferencesForMode,
  type ResolvedWorkerLaunch
} from '../launch/worker-launch-preferences'
import {
  createExistingWorktreeWorkerTerminal,
  createStructuredWorkerSessionForWorktree,
  type WorkerEffect
} from './worker-placement-topology'
import { createForkedStructuredWorkerSession } from '../../../structured-workers/orchestration-forked-worker-session'
import type { ForkCurrentSource } from '../fork/worker-fork-current-source'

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
  launch: ResolvedWorkerLaunch
  effects: WorkerEffect[]
}

function recordSurfaceStage(args: WorkerSurfaceFactoryArgs, worktreeId: string): void {
  args.db.workerStages.recordWorkerStage({
    dispatchId: args.dispatchId,
    stage: 'terminal_creating',
    worktreeId,
    effects: args.effects
  })
}

export async function createWorkerChat(
  args: WorkerSurfaceFactoryArgs,
  worktreeId: string,
  agent: string
) {
  recordSurfaceStage(args, worktreeId)
  const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
  return createStructuredWorkerSessionForWorktree({
    runtime: args.runtime,
    worktreeId,
    agent,
    dispatchId: args.dispatchId,
    parentPermission: args.parentPermission,
    ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
    effects: args.effects,
    person: workerTabPerson(args.runtime.parts.bots.records.list(), dispatch, worktreeId)
  })
}

export async function createForkedWorkerChat(
  args: WorkerSurfaceFactoryArgs,
  worktreeId: string,
  source: ForkCurrentSource
) {
  recordSurfaceStage(args, worktreeId)
  const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
  return createForkedStructuredWorkerSession({
    runtime: args.runtime,
    worktreeId,
    dispatchId: args.dispatchId,
    source,
    parentPermission: args.parentPermission,
    ...(args.launch.preferences ? { launchPreferences: args.launch.preferences } : {}),
    effects: args.effects,
    person: workerTabPerson(args.runtime.parts.bots.records.list(), dispatch, worktreeId)
  })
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
  return {
    createStructuredSession: async ({ worktreeId }) => {
      const session = await createWorkerChat(args, worktreeId, agent)
      onStructuredSession(session)
      return {
        sessionId: session.identity.sessionId,
        handle: session.identity.handle,
        fence: session.fence
      }
    },
    createTerminalAgent: async ({ worktreeId }) => {
      if (await worksAwayFromComputersGitHub(args.runtime.parts, args.db, args.dispatchId)) {
        throw cannotKeepGitHubApart(agent)
      }
      recordSurfaceStage(args, worktreeId)
      const dispatch = args.db.dispatches.getDispatchContextById(args.dispatchId)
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
      const warning = joinWorkerStartWarnings(dropped, terminal.warning)
      return {
        handle: terminal.handle,
        terminalCreation: terminal,
        ...(warning ? { warning } : {})
      }
    }
  }
}
