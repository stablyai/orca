import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RpcCallerScope } from '../../../../callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  DispatchContextRow,
  RunRow,
  TaskRow
} from '../../../../../orchestration/db/orchestration-records'
import type { OrchestrationEntryCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import type { OrchestrationPartyIdentity as OrchestrationCallerIdentity } from '../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import type { AgentLaunchModeReceipt as WorkerStartModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { CoordinatorChatPermission } from './worker-chat-permission'
import type { WorkerStartMutation } from './worker-start-mutation'
import type { WorkerFollowUp } from '../follow-up/worker-follow-up-placement'
import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { ArchivedWorkerResume } from './worker-start-archive-resume'

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of`, a follow-up or a bot's chat, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `model` came from a bot's chat, never supplied by callers. */
  modelFromBotChat?: true
  /** Set internally when `effort` came from a bot's chat, never supplied by callers. */
  effortFromBotChat?: true
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
  /** Set internally once `resumeFrom` restored the archive into this start's worktree. */
  archivedResume?: ArchivedWorkerResume
  /** Set internally for an attached tester or reviewer: its role's git guard and own directories. */
  attachEnv?: Record<string, string>
  /** Set internally when `agent` was inherited from a local custom ACP `--retry-of` Dispatch, never supplied by callers. */
  inheritedCustomAcpAgent?: boolean
  /** Set internally when `forQuestion` is the caller's only open question, never supplied by callers. */
  questionInferred?: boolean
}

export type LocalWorkerStartRequest = {
  params: WorkerStartInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  /** Called only once effect-free validation passes, so a refused start binds no new Run. */
  bindRun: () => RunRow
  taskDeps: string[] | undefined
  coordinator: OrchestrationCallerIdentity | null
  callerSession?: OrchestrationEntryCaller
  /** Who the call came from (`startingDispatchCreator`): whose work this worker is. */
  callerScope?: RpcCallerScope
  /** Whom the turn it was called from is for (`startedWorkIsFor`). */
  startedFor?: readonly BotRequestAsker[]
  existingTask?: TaskRow
  orchestrationMutation?: WorkerStartMutation
  /** Settings-driven; the executing host still gets to refuse below. */
  mode: WorkerStartModeReceipt
  parentPermission: CoordinatorChatPermission | undefined
  /** Stamped on the Dispatch so the workers this one starts start as chats too. */
  chatLineage?: boolean
  /** Set when a worker starts its own helper; the helper reports to this Dispatch. */
  helperCreator?: DispatchContextRow
  followUp?: WorkerFollowUp
  itemWaitEvent?: number
  /** The handoff mail this worker is started for (`handoffOfWorkerStart`). */
  handoffMessageId?: string
}
