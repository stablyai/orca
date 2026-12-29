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

export type WorkerStartPolicyRouting = {
  /** Pre-hook selection, preserved when `orchestration.workerStart.before` rewrites launch options. */
  requested: {
    agent: string | null
    model: string | null
    effort: string | null
  }
  /** Post-hook explicit model/effort overrides chosen for this start (distinct from chat defaults). */
  selectedPreferences: {
    model: string | null
    effort: string | null
  }
  rewritten: boolean
  /** True only when the hook explicitly changed `agent`. */
  agentRewritten: boolean
  reason?: string
}

export type WorkerStartInput = Omit<
  z.infer<typeof WorkerStartParams>,
  'inheritedLaunchPreferences'
> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of` or a follow-up, or
   *  forwarded by the paired Orca coordinating a cross-host retry. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
  /** Set internally when `forQuestion` is the caller's only open question, never supplied by callers. */
  questionInferred?: boolean
  /** Set internally when `orchestration.workerStart.before` rewrote launch options or recorded a reason. */
  policyRouting?: WorkerStartPolicyRouting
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
