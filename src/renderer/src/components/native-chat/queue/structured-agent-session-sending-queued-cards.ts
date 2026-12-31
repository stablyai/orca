import { toast } from 'sonner'
import { agentSessionSendBodyFingerprint } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuedMessageDeleteResult
} from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionOptimisticMessage } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { handedOffQueuedMessageIds } from '../../../../../shared/agent-session/view/structured-agent-session-draft-hand-off'
import {
  queuedMessageCardContent,
  queuedMessageSteersIn,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { translate } from '@/i18n/i18n'
import { returnMessageToComposer } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import { startQueuedEditLease } from './editing/structured-agent-session-queued-edit-lease'
import { structuredSessionOperationId } from '../session/structured/writes/structured-agent-session-operation-id'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import {
  findStructuredAgentSessionPendingSend,
  updateStructuredAgentSessionPendingSend,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  pendingStructuredAgentSessionSendSettlement,
  stopStructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import type { StructuredAgentSessionWriteFields } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-write-method'
import type {
  AdmitStructuredAgentSessionAction,
  StructuredAgentSessionMutate,
  StructuredAgentSessionWrite
} from '../session/structured/writes/use-structured-agent-session-mutate'

/** A send whose reply was lost stays unknown until the host records its id, as a row or a card. */
export function unconfirmedSendAwaitsHost(
  pending: readonly StructuredAgentSessionPendingSend[],
  queuedMessages: readonly AgentSessionQueuedMessage[] | null,
  submissions: readonly AgentJournalSubmission[]
): boolean {
  const unconfirmed = pending.filter((entry) => entry.phase === 'unconfirmed')
  if (unconfirmed.length === 0) {
    return false
  }
  const recorded = new Set([
    ...submissions.map((submission) => submission.clientMessageId),
    ...(queuedMessages ?? []).map((message) => message.messageId)
  ])
  return unconfirmed.some((entry) => !recorded.has(entry.clientMessageId))
}

export function sendingQueuedMessageCards(
  entries: readonly StructuredAgentSessionPendingSend[],
  chatAgent?: string
): QueuedMessageCard[] {
  return entries.map((entry, index) => ({
    messageId: entry.clientMessageId,
    // After every card the host holds, in send order.
    position: Number.MAX_SAFE_INTEGER - entries.length + index,
    ...queuedMessageCardContent(entry.body, chatAgent),
    state: 'waiting',
    hold: 'sending'
  }))
}

/** Host-owned cards and active queue requests stay out of transcript echoes; recorded sends remain until their row arrives. */
export function pendingSendsOutsideQueuedCards<
  Send extends {
    clientMessageId: string
    delivery?: 'queue-if-active'
    phase?: string
    uploadState?: 'uploading' | 'failed'
  }
>(pending: readonly Send[], heldIds: readonly string[], isWorking: boolean): readonly Send[] {
  const held = new Set(heldIds)
  const next = pending.filter(
    (entry) =>
      !held.has(entry.clientMessageId) &&
      !(
        isWorking &&
        entry.delivery === 'queue-if-active' &&
        entry.phase !== 'unconfirmed' &&
        entry.uploadState === undefined
      )
  )
  return next.length === pending.length ? pending : next
}

export function pendingQueueSendsOnTheirWay(
  pending: readonly StructuredAgentSessionPendingSend[],
  heldIds: readonly string[],
  submissions: readonly AgentJournalSubmission[]
): StructuredAgentSessionPendingSend[] {
  if (pending.length === 0) {
    return []
  }
  const recorded = handedOffQueuedMessageIds(submissions)
  for (const id of heldIds) {
    recorded.add(id)
  }
  for (const submission of submissions) {
    recorded.add(submission.clientMessageId)
  }
  return pending.filter(
    (entry) =>
      // The host's reply lands before the list that holds its card: keep this one drawn until then.
      (entry.phase === 'sending' || entry.recordedDisposition === 'queued') &&
      entry.uploadState === undefined &&
      entry.delivery === 'queue-if-active' &&
      !recorded.has(entry.clientMessageId)
  )
}

/** Steers the running turn has yet to take in read as sent messages, as when the host steers at once. */
export function steeringQueuedMessageEchoes(
  queuedMessages: readonly AgentSessionQueuedMessage[] | null | undefined,
  submissions: readonly AgentJournalSubmission[],
  pending: readonly Pick<StructuredAgentSessionPendingSend, 'clientMessageId' | 'queuedAt'>[],
  session: { agentWorking: boolean; queuePaused: boolean }
): StructuredAgentSessionOptimisticMessage[] {
  const steering = (queuedMessages ?? []).filter((message) =>
    queuedMessageSteersIn(message, session)
  )
  if (steering.length === 0) {
    return []
  }
  const handedOff = handedOffQueuedMessageIds(
    submissions.filter((submission) => submission.dispatchState !== 'rejected')
  )
  const sentAt = new Map(pending.map((entry) => [entry.clientMessageId, entry.queuedAt]))
  return steering
    .filter((message) => !handedOff.has(message.messageId))
    .sort((left, right) => left.position - right.position)
    .map((message) => ({
      clientMessageId: message.messageId,
      body: message.body,
      queuedAt: sentAt.get(message.messageId) ?? null,
      phase: 'recorded',
      steers: true
    }))
}

type SendingQueuedCardDisposition = 'queued' | 'dispatched' | 'none'

/** Wait for an unacknowledged queued row's send to settle and report whether the host still holds a card. */
async function awaitSendingQueuedCardRecorded(args: {
  sessionId: string
  messageId: string
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  isCurrent: () => boolean
  unconfirmedKind: 'send' | 'command'
}): Promise<SendingQueuedCardDisposition> {
  const { cards, isCurrent, messageId, queuedMessages, sessionId, unconfirmedKind } = args
  const pendingSettlement = pendingStructuredAgentSessionSendSettlement(messageId)
  if (pendingSettlement) {
    const { disposition, outcome } = await pendingSettlement
    if (outcome === 'unconfirmed') {
      if (isCurrent()) {
        toast.error(agentSessionWriteFailureText({ kind: 'unconfirmed' }, unconfirmedKind))
      }
      return 'none'
    }
    if (outcome !== 'recorded') {
      return 'none'
    }
    return disposition === 'dispatched' ? 'dispatched' : 'queued'
  }
  if (!cards.some((card) => card.messageId === messageId && card.hold === 'sending')) {
    return 'queued'
  }
  const settled = findStructuredAgentSessionPendingSend(sessionId, messageId)
  if (settled?.phase === 'unconfirmed') {
    if (isCurrent()) {
      toast.error(agentSessionWriteFailureText({ kind: 'unconfirmed' }, unconfirmedKind))
    }
    return 'none'
  }
  if (settled?.phase === 'recorded') {
    return settled.recordedDisposition === 'dispatched' ? 'dispatched' : 'queued'
  }
  return queuedMessages?.some((message) => message.messageId === messageId) ? 'queued' : 'none'
}

export function alreadySentQueuedMessageNotice(): void {
  toast.error(
    translate('components.native-chat.queuedMessages.alreadySent', 'This message was already sent.')
  )
}

type QueuedCardAction = {
  sessionId: string
  messageId: string
  cards: readonly QueuedMessageCard[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  isCurrent: () => boolean
  mutate: StructuredAgentSessionMutate | null
  write?: StructuredAgentSessionWrite
  deleteFingerprintCapable?: boolean
  composerScopeKey?: string
}

type QueuedCardSendAction = QueuedCardAction & {
  sending: readonly StructuredAgentSessionPendingSend[]
  sendFingerprintCapable: boolean
  target: RuntimeClientTarget
}

function queuedCardRecovery(
  args: QueuedCardAction,
  body: AgentSessionQueuedMessage['body'] | undefined
) {
  const scope = args.composerScopeKey
  if (!scope || !args.write || !args.deleteFingerprintCapable || !body) {
    return undefined
  }
  const card = args.cards.find(({ messageId }) => messageId === args.messageId)
  if (
    !card ||
    card.from ||
    card.itemOwner ||
    card.notEditable ||
    body.blocks.some((block) => block.type === 'image-ref' && !block.path)
  ) {
    return undefined
  }
  const fingerprint = agentSessionSendBodyFingerprint(args.sessionId, body)
  return {
    fingerprint,
    restore: () => {
      returnMessageToComposer(
        scope,
        `queue-undo-${args.messageId}`,
        body.blocks,
        undefined,
        undefined,
        body.skills,
        { independent: true }
      )
    }
  }
}

const SEND_UNDO_MS = 5_000

function waitForQueuedSendUndo(): Promise<boolean> {
  return new Promise((resolve) => {
    const notice = toast.message(
      translate(
        'components.native-chat.queuedMessages.sendingSoon',
        'Sending queued message in 5 seconds.'
      ),
      {
        duration: Infinity,
        action: {
          label: translate('components.native-chat.queuedMessages.undo', 'Undo'),
          onClick: () => {
            clearTimeout(timer)
            resolve(true)
          }
        }
      }
    )
    const timer = setTimeout(() => {
      toast.dismiss(notice)
      resolve(false)
    }, SEND_UNDO_MS)
  })
}

export async function sendQueuedMessageCard(args: QueuedCardSendAction): Promise<void> {
  const { messageId, mutate } = args
  if (!mutate) {
    return
  }
  // Bind Send to the visible draft before waiting for a pending send to settle.
  const queuedBody = args.queuedMessages?.find((card) => card.messageId === messageId)?.body
  const recovery = queuedCardRecovery(args, queuedBody)
  const body = queuedBody ?? args.sending.find((entry) => entry.clientMessageId === messageId)?.body
  const reviewed =
    args.sendFingerprintCapable && body
      ? {
          expectedBodyFingerprint:
            recovery?.fingerprint ?? agentSessionSendBodyFingerprint(args.sessionId, body)
        }
      : {}
  if ((await awaitSendingQueuedCardRecorded({ ...args, unconfirmedKind: 'send' })) !== 'queued') {
    return
  }
  const send = () =>
    mutate('agentSession.queuedMessageSend', 'agentSession.queuedMessageSend', {
      messageId,
      ...reviewed
    })
  if (!recovery || !args.sendFingerprintCapable) {
    await send()
    return
  }
  if (!args.isCurrent()) {
    return
  }

  // A renderer timer alone cannot stop the host's drain from sending the card.
  const lease = startQueuedEditLease({
    target: args.target,
    sessionId: args.sessionId,
    messageId,
    editId: structuredSessionOperationId(),
    expectedBodyFingerprint: recovery.fingerprint,
    onLost: () => {}
  })
  try {
    const hold = await lease.acquired.catch(() => null)
    if (hold?.status !== 'held') {
      if (args.isCurrent()) {
        toast.error(
          translate(
            'components.native-chat.queuedMessages.sendHoldFailed',
            'Could not prepare this queued message to send. Check the queue and try again.'
          )
        )
      }
      return
    }
    if (!(await waitForQueuedSendUndo())) {
      await send()
      return
    }
    await withdrawQueuedMessageCard(args, {
      fingerprint: recovery.fingerprint,
      onDeleted: recovery.restore
    })
  } finally {
    lease.end()
  }
}

async function withdrawQueuedMessageCard(
  args: QueuedCardAction,
  recovery?: { fingerprint: string; onDeleted: () => void }
): Promise<void> {
  const method = 'agentSession.queuedMessageDelete'
  const fields = {
    messageId: args.messageId,
    ...(recovery ? { expectedBodyFingerprint: recovery.fingerprint } : {})
  }
  const settle = (result: AgentSessionQueuedMessageDeleteResult | null | undefined) => {
    if (result && (result.deleted || result.disposition !== 'dispatched')) {
      const pending = findStructuredAgentSessionPendingSend(args.sessionId, args.messageId)
      if (pending?.phase === 'recorded' && pending.recordedDisposition === 'queued') {
        updateStructuredAgentSessionPendingSend(args.sessionId, args.messageId, null)
      }
    }
    if (result?.deleted) {
      recovery?.onDeleted()
    } else if (args.isCurrent() && result?.disposition === 'dispatched') {
      alreadySentQueuedMessageNotice()
    }
  }
  const write = args.write
  if (!recovery || !write) {
    settle(await args.mutate?.(method, method, fields))
    return
  }

  // A lost reply may hide a committed withdrawal. Reuse its receipt before restoring.
  const operationId = structuredSessionOperationId()
  const attempt = () => write(method, method, fields, operationId)
  const uncertain = (outcome: Awaited<ReturnType<typeof attempt>>) =>
    outcome.kind === 'not-done' && outcome.failure.kind === 'unconfirmed'
  let awaitingReceipt = false
  let checking = false
  const confirm = async (retryOnce: boolean): Promise<void> => {
    if (checking) {
      return
    }
    checking = true
    let outcome = await attempt()
    awaitingReceipt ||= uncertain(outcome)
    if (retryOnce && awaitingReceipt) {
      outcome = await attempt()
    }
    if (outcome.kind === 'done') {
      settle(outcome.value)
    } else if (outcome.kind === 'not-done') {
      if (awaitingReceipt) {
        toast.error(outcome.notice, {
          duration: Infinity,
          action: {
            label: translate('components.native-chat.queuedMessages.retry', 'Retry'),
            onClick: () => void confirm(false)
          }
        })
        checking = false
      } else if (args.isCurrent()) {
        toast.error(outcome.notice)
      }
    }
  }
  await confirm(true)
}

export async function deleteQueuedMessageCard(args: QueuedCardAction): Promise<void> {
  if (stopStructuredAgentSessionPendingSend(args.sessionId, args.messageId)) {
    return
  }
  const body = args.queuedMessages?.find((card) => card.messageId === args.messageId)?.body
  const recovery = queuedCardRecovery(args, body)
  const state = await awaitSendingQueuedCardRecorded({ ...args, unconfirmedKind: 'command' })
  if (state === 'dispatched') {
    if (args.isCurrent()) {
      alreadySentQueuedMessageNotice()
    }
    return
  }
  if (state !== 'queued') {
    return
  }
  await withdrawQueuedMessageCard(
    args,
    recovery && {
      fingerprint: recovery.fingerprint,
      onDeleted: () =>
        toast.message(
          translate('components.native-chat.queuedMessages.deleted', 'Queued message deleted.'),
          {
            duration: 15_000,
            action: {
              label: translate('components.native-chat.queuedMessages.undo', 'Undo'),
              onClick: recovery.restore
            }
          }
        )
    }
  )
}

export type QueuedCommandStop = {
  /** What a confirmation agrees to: this runtime, message, outgoing agent and destination. */
  key: string
  messageId: string
  agent: string
  request: () => Promise<unknown>
}

/** Offers the chat's ordinary background Stop on the switch its commands hold; the queue is untouched. */
export function queuedCommandStop(
  args: {
    commandStopFence?: number | null
    chatAgent?: string
    hasPendingPrompt: boolean
    stopping: boolean
    sending?: readonly StructuredAgentSessionPendingSend[]
    admit: AdmitStructuredAgentSessionAction
    editTransport: { sessionId: string }
  },
  cards: readonly QueuedMessageCard[],
  run: (keys: string[], pending: 'send', action: () => Promise<unknown>) => Promise<unknown>
): { commandStop?: QueuedCommandStop } {
  const { admit, chatAgent, commandStopFence: fence = null } = args
  if (
    fence === null ||
    args.hasPendingPrompt ||
    args.stopping ||
    args.sending?.some((entry) => entry.phase === 'sending')
  ) {
    return {}
  }
  const card = cards.find(
    (held) =>
      held.waitsForBackgroundTasks &&
      !held.from &&
      !held.orca &&
      !held.automationRun &&
      !held.itemOwner
  )
  if (!card || !isTuiAgent(card.switchesTo)) {
    return {}
  }
  const { messageId, switchesTo: agent } = card
  // Its own lock, never a message id: Edit and Delete stay available while the request is out.
  const request = () =>
    run(['\u0000command-stop'], 'send', async () => {
      const action = admit()
      const method = 'agentSession.cancel'
      const fields = {
        turnId: 'background-tasks',
        scope: 'background-tasks',
        commandsOnly: true
      } satisfies StructuredAgentSessionWriteFields<'agentSession.cancel'>
      // Consent was for this runtime; a newer one needs its own.
      return action?.fence === fence ? action.mutate(method, method, fields) : null
    })
  const key = JSON.stringify([args.editTransport.sessionId, fence, messageId, chatAgent, agent])
  return { commandStop: { key, messageId, agent, request } }
}
