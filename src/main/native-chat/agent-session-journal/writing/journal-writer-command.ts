import type { JournalForkInstall } from '../forks/journal-fork-stages'
import type { JournalSendAdmission } from '../journal-send-admission'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import type {
  AgentSessionQueueBatch,
  AgentSessionQueuedMessageMoveAnchor
} from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { AgentSessionProviderContextBoundary } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import type {
  AgentJournalEpochReason,
  JournalEpochRow,
  JournalStopEvent
} from '../durable-rows/journal-row-schema'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import type { QueuedMessageHoldReason } from '../queued-messages/queued-message-table'
import type { JournalQueueReopenCause } from '../queued-messages/queued-message-pause-marks'
import type { AgentJournalDispatchRejection } from '#shared/agent-session/failures/agent-session-failure-words'
import type { JournalSubmissionSelector } from '../submissions/journal-submission-selector'
import type { QueuedMessageUpdate } from '../queued-messages/queued-message-update'
import type {
  JournalItemAppendOptions,
  JournalLateDispatchInput,
  JournalShutdownCutInput,
  JournalCommandSettlementInput,
  JournalCommandOpenInput,
  JournalHandoverInput,
  JournalSubmissionConsume,
  JournalSubmissionInput,
  JournalDeadGenerationSettlementInput,
  JournalStaleSettlementInput,
  JournalPromptMutationInput,
  JournalPromptDeliveredInput,
  JournalUnheldTurnsSettlementInput,
  JournalStartFailureSettlementInput,
  JournalItemAppendInput,
  JournalLifecycleBatchInput,
  ResolveDispatchInput
} from '../journal-store-contracts'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity,
  AgentSessionJournalIdentity
} from '#shared/agent-session/journal/agent-session-journal-identity'
import type { JournalWriterEffect } from '../journal-writer-effects'
import type { JournalWriterHostFacts } from './journal-writer-host-facts'
import type { JournalWriterStep } from './journal-writer-step'
import type { JournalDomainEditLeaseOperation } from '../queued-messages/journal-domain-edit-leases'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { JournalRewindCut } from '../rewind/journal-domain-rewind-cut'

/** The writer chooses the projection epoch; callers identify only their live open handle. */
/** A fence recovers the last run's obligations; `keptWriter`: its writer still runs, so nothing is settled. */
export type JournalOpenRecovery = { fence: number } | 'keptWriter'

export type JournalWriterTarget = { sessionId: string; epoch: string; ownerToken: string }

export type JournalHandoverClaimInput = Pick<
  Required<Extract<ResolveDispatchInput, { state: 'pending' }>>,
  'clientMessageId' | 'fence' | 'turnScope' | 'carries' | 'handedOverAt'
> & {
  /** Names the attempt: a later one can reuse the message id. */
  acceptedSequence: number | undefined
  /** The same owner's claim, moved to its new agent process. */
  renew: boolean
}

type JournalWriterCoreOperation =
  | ({ kind: 'item' } & JournalItemAppendInput)
  | { kind: 'tombstone'; identity: AgentJournalItemIdentity; fence: number }
  | {
      kind: 'lifecycle'
      input: JournalLifecycleBatchInput
      takenStop?: { turnId: string; completedAt: number }
    }
  | { kind: 'dispatch'; input: ResolveDispatchInput; onlyIfUnsettled?: true }
  | { kind: 'stop'; event: Omit<JournalStopEvent, 'at'>; fence: number }
  | { kind: 'queue-resume'; fence: number; onlyRestarted?: true; resumeInterrupted?: true }
  | { kind: 'queue-reopen'; fence: number; since?: number; cause: JournalQueueReopenCause }

export type JournalWriterOperation =
  | JournalWriterCoreOperation
  | JournalWriterInputOperation
  | {
      kind: 'steps'
      steps: readonly JournalWriterStep[]
      dropped?: boolean
    }

function assistantOutput(body: JournalItemAppendInput['body']): boolean {
  return body.kind === 'message' && (body.role === 'assistant' || body.role === 'reasoning')
}

/** Unknown resolutions may open a prompt, settle a turn or change its inputs. */
export function isAssistantOutputWrite(operation: JournalWriterOperation): boolean {
  if (operation.kind === 'item') {
    return assistantOutput(operation.body)
  }
  return (
    operation.kind === 'steps' &&
    operation.steps.every((step) => {
      if (step.kind === 'item') {
        return assistantOutput(step.body)
      }
      return (
        step.kind === 'resolved-item' &&
        (step.resolution.kind === 'text-snapshot' || step.resolution.kind === 'literal') &&
        assistantOutput(step.resolution.body)
      )
    })
  )
}

/** No callbacks, pre-folded outcomes, assigned revisions or host-chosen durability cross this port. */
export type JournalWriterCommand = {
  forkInstall?: JournalForkInstall
  target: JournalWriterTarget
  operation: JournalWriterOperation
  effects?: readonly JournalWriterEffect[]
  /** Host-memory facts; commands that read none may omit them. */
  facts?: JournalWriterHostFacts
  /** The host's clock at admission, so host-staged receipts agree with the row's time. */
  savedAt?: number
  /** Scheduling only: the chat has a send in flight, so this write goes ahead of bulk work. */
  urgent?: true
}

type JournalWriterInputOperation =
  | ({ kind: 'send-admission'; owesWork?: true } & JournalSendAdmission)
  | { kind: 'automatic-submission'; clientMessageId: string; fence: number }
  | {
      kind: 'queue-batch'
      batch: AgentSessionQueueBatch
      clientMessageId: string
      fence: number
      /** Switching is released, so a card picked for another agent can't join the batch. */
      picksApply?: true
      /** The host asked about every teammate's message in it; without, one stops the batch. */
      teammatesMayRun?: true
    }
  | { kind: 'edit-lease'; operation: JournalDomainEditLeaseOperation }
  | {
      kind: 'submission'
      input: JournalSubmissionInput
      /** `owed` asks the host, after validation, whether mail is still owed at handover. */
      consume?: Omit<JournalSubmissionConsume, 'owed'> & { owed?: true }
    }
  | { kind: 'accept-late'; input: Extract<ResolveDispatchInput, { state: 'accepted' }> }
  | { kind: 'late-dispatch'; input: JournalLateDispatchInput }
  | { kind: 'shutdown-cut'; input: JournalShutdownCutInput }
  | { kind: 'command-settle'; input: JournalCommandSettlementInput }
  | { kind: 'command-open'; input: JournalCommandOpenInput }
  | { kind: 'handover'; input: JournalHandoverInput | JournalHandoverClaimInput }
  | {
      kind: 'queue-insert'
      input: {
        messageId: string
        body: AgentJournalMessageItem
        requireAttachments?: true
        holdReason?: string
        options?: AgentSessionExecutionOptions
        deliveryMode?: 'queue' | 'steer'
        unattended?: boolean
      }
    }
  | { kind: 'queue-update'; input: QueuedMessageUpdate }
  | { kind: 'queue-hold'; messageIds: readonly string[]; reason: QueuedMessageHoldReason }
  | { kind: 'queue-return'; messageIds: readonly string[] }
  | { kind: 'queue-withdraw'; messageIds: readonly string[] }
  | { kind: 'queue-move'; input: { messageId: string } & AgentSessionQueuedMessageMoveAnchor }
  /** keepQueued releases a hold only: a card picked for another agent never joins the running turn. */
  | { kind: 'queue-steer'; messageId: string; keepQueued?: true }
  | { kind: 'queue-reopen-mark'; fence: number; since?: number; cause: JournalQueueReopenCause }
  | { kind: 'pending-unknown'; fence: number; reason?: string }
  | { kind: 'pending-reject'; fence: number; rejection: AgentJournalDispatchRejection }
  | {
      kind: 'queued-reject'
      fence: number
      rejection: AgentJournalDispatchRejection
      select?: JournalSubmissionSelector
    }
  | {
      kind: 'hold-unsent'
      fence: number
      hold:
        | { cause: 'hostRestarted' }
        | {
            cause: 'chatClosed'
            select?: JournalSubmissionSelector
            returned?: AgentJournalDispatchRejection
          }
      unrun?: true | JournalSubmissionSelector
    }
  | {
      kind: 'stop-accept'
      event: Omit<JournalStopEvent, 'at'>
      fence: number
      /** The host's current-work answer, read on its lane just before this command. */
      liveTurnId: string | null
      /** The connector's cloud tells a message this Stop takes back with its turn (stop_covered). */
      coversConnectorFollowUps?: true
    }
  | { kind: 'goal-withdraw'; identity: AgentJournalItemIdentity; fence: number }
  | {
      kind: 'item-claiming'
      identity: AgentJournalItemIdentity
      body: AgentJournalMessageItem
      options: JournalItemAppendOptions
    }
  | { kind: 'open'; recover?: JournalOpenRecovery; agent?: AgentSessionJournalIdentity['agent'] }
  | JournalWriterContextOperation
  | JournalWriterSettlementOperation

type JournalWriterContextOperation =
  | { kind: 'fork-install' }
  | {
      kind: 'rewind-cut'
      rewind: AgentSessionRewindRecord
      fence: number
      expectedCut: JournalRewindCut | null
    }
  | { kind: 'context-clear'; boundary: AgentSessionProviderContextBoundary }
  | {
      kind: 'context-rewind'
      floor: AgentJournalCursor
      fence: number
      items: readonly JournalReplacementItem[]
    }
  | {
      kind: 'epoch-replace'
      historyOrigin?: JournalEpochRow['historyOrigin']
      reason: AgentJournalEpochReason
      fence: number
      items: readonly JournalReplacementItem[]
      providerHandle?: JournalEpochRow['providerHandle']
    }

type JournalWriterSettlementOperation =
  | { kind: 'stale-settle'; input: JournalStaleSettlementInput }
  | { kind: 'dead-generation-settle'; input: JournalDeadGenerationSettlementInput }
  | { kind: 'unheld-turns-settle'; input: JournalUnheldTurnsSettlementInput }
  | { kind: 'start-failure-settle'; input: JournalStartFailureSettlementInput }
  | { kind: 'prompt-mutate'; input: JournalPromptMutationInput | JournalPromptDeliveredInput }
