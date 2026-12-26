import { randomUUID } from 'node:crypto'
import {
  KeptChatParams,
  UseAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import { getManagedAccountDisplayName } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import {
  readAgentSessionFailureFact,
  waitsForChatAccount
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import {
  refuseUnclassified,
  type AgentSessionWireRefusal
} from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { claudeChatAccount } from '../../../../claude/structured/launch/claude-chat-account'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'
import type { QueuedMessageRow } from '../../../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import {
  bindTarget,
  moving
} from '../../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { StructuredAgentSessionCaller } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  requireInstalledStructuredHost,
  structuredSendCallerFor
} from '../structured-sessions/creation/structured-agent-session-gate'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod, notShared, type RpcContext } from '../../core'

export type KeptSend = {
  sessionId: string
  /** The account the button named; null is the system default. */
  accountId: string | null
  messages: readonly { messageId: string; fingerprint: string }[]
  caller: StructuredAgentSessionCaller
  operationId: string
  workerActive: (sessionId: string) => boolean
  /** Undefined while the account has usage left. */
  spentUntil?: (accountId: string | null, model: string | undefined) => number | null | undefined
}

function requirePerson(ctx: RpcContext): void {
  if (!isPersonRpcCaller(ctx)) {
    throw new Error('Only a person can choose the account of a chat.')
  }
}

const refused = (why: string) => refuseUnclassified('agent_session_operation_invalid', why)
const CHANGED = 'This chat or the selected account changed. Try again.'

/** Ready to run on the selected account, or why not. Read in the chat's lane, right before the send. */
async function bindSelectedAccount(
  host: StructuredAgentSessionHost,
  input: KeptSend,
  row: QueuedMessageRow
): Promise<AgentSessionWireRefusal | undefined> {
  const { sessionId, accountId } = input
  const record = host.deps.store.getRecord(sessionId)
  const session = host.moveSession(sessionId)
  const chat = record && claudeChatAccount(record)
  if (!record || !session || chat?.reason !== 'removed') {
    return refused(CHANGED)
  }
  const { router } = chat
  const account = accountId === null ? null : router.savedAccount(accountId)
  const current = () =>
    chat.current() &&
    router.hostSelection().hostPick?.id === accountId &&
    (accountId === null || !!router.savedAccount(accountId))
  const prior = session.restartSelection
  if (
    !current() ||
    row.state !== 'returned' ||
    !waitsForChatAccount(row.returnedRejection) ||
    (record.stagedTargetSelection ?? row.targetSelection ?? { agent: 'claude' }).agent !==
      'claude' ||
    session.child ||
    host.reads.agentStarting(sessionId) ||
    moving.has(session.journal) ||
    (prior &&
      (await session.journal.reads.submission(prior.messageId))?.dispatchState === 'pending')
  ) {
    return refused(CHANGED)
  }
  if (input.workerActive(sessionId) || host.deps.hasOpenDispatch?.(record)) {
    return refused(AGENT_SESSION_WRITE_NOTICE_COPY.workerTaskOpen)
  }
  const name = account?.email ?? 'System default'
  if (account?.signedOutAt !== undefined) {
    return refused(`${name} is signed out.`)
  }
  if (input.spentUntil?.(accountId, record.options?.model) !== undefined) {
    return refused(`${name} is out of usage.`)
  }
  // The start itself moves the chat: a refused or failed one leaves it, and the message, as they were.
  session.restartSelection = {
    messageId: input.operationId,
    ...bindTarget(session, { accountId, current })
  }
  return undefined
}

/** Sends the first shown message on the selected account; once it runs, the others follow in order. */
export async function sendKeptMessages(
  host: StructuredAgentSessionHost,
  input: KeptSend
): Promise<void> {
  const { sessionId, accountId } = input
  const [first, ...followers] = input.messages
  const fields = { messageId: first!.messageId, expectedBodyFingerprint: first!.fingerprint }
  const sent = await host.queued.queuedMessageSend(
    input.caller,
    {
      envelope: {
        sessionId,
        clientOperationId: input.operationId,
        expectedRuntimeFence: host.deps.store.getConversation(sessionId)?.currentFence ?? null,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.queuedMessageSend',
          sessionId,
          fields
        })
      },
      ...fields
    },
    (row) => bindSelectedAccount(host, input, row)
  )
  if (!sent.ok) {
    throw new Error(sent.refusal.message)
  }
  const settled = await host.waitForSendSettlement(sessionId, sent.value.clientMessageId, {
    until: 'dispatched',
    budgetMs: STRUCTURED_AGENT_SESSION_START_WAIT_MS,
    signal: host.moveSignal()
  })
  const value = settled?.value
  if (!value || !('submission' in value) || value.submission.dispatchState !== 'accepted') {
    return
  }
  await host.serialize(sessionId, async () => {
    const queue = host.moveSession(sessionId)?.journal.queuedMessages
    const record = host.deps.store.getRecord(sessionId)
    const chat = record && claudeChatAccount(record)
    if (
      !queue ||
      !record ||
      !(chat?.selected && chat.accountId === accountId) ||
      input.workerActive(sessionId) ||
      host.deps.hasOpenDispatch?.(record)
    ) {
      return
    }
    for (const { messageId, fingerprint } of followers) {
      if (
        (await queue.editHeld(messageId)) ||
        !(await queue.releaseReturned(messageId, fingerprint))
      ) {
        return
      }
    }
  })
}

export const KEPT_CHAT_METHODS = [
  defineMethod({
    name: 'accounts.keptChat',
    ...notShared('accounts-admin'),
    params: KeptChatParams,
    handler: async ({ sessionId, messageId }, ctx): Promise<KeptChatAccount | null> => {
      requirePerson(ctx)
      const host = await requireInstalledStructuredHost(ctx, sessionId, true)
      const record = host.deps.store.getRecord(sessionId)
      const chat = record && claudeChatAccount(record)
      const journal = host.moveSession(sessionId)?.journal
      if (!chat || chat.accountId === null || !journal) {
        return null
      }
      const removed = chat.reason === 'removed'
      // For a removed account, what matters is the selected one, which its message would run on.
      const accountId = removed
        ? (chat.router.hostSelection().hostPick?.id ?? null)
        : chat.accountId
      const account = accountId === null ? undefined : chat.router.savedAccount(accountId)
      // A start can report a sign-out the account has no saved mark for yet; a later sign-in ends it.
      const card = await journal.queuedMessages.get(messageId)
      const failure =
        card?.state === 'returned' && readAgentSessionFailureFact(card.returnedRejection)
      const sent =
        failure &&
        (failure.kind === 'notSignedIn' || (!removed && failure.keptAccount === 'signed_out')) &&
        (await journal.reads.submission(card.consumedAs ?? messageId))
      const signedOut =
        account?.signedOutAt !== undefined ||
        // One from before the chat's last start is about the account it ran on then.
        (account &&
          sent &&
          sent.submittedAt > account.lastAuthenticatedAt &&
          sent.fence >= (record.launchedAccount?.fence ?? 0))
      if (!signedOut && !removed) {
        return null
      }
      const names = ctx.runtime.requireStore().getSettings().managedAccountDisplayNames
      const name = accountId && getManagedAccountDisplayName(names, 'claude', accountId)
      return {
        state: signedOut ? 'signed_out' : 'removed',
        accountId,
        label: name || account?.email
      }
    }
  }),
  defineMethod({
    name: 'accounts.useAccount',
    ...notShared('accounts-admin'),
    params: UseAccountParams,
    handler: async (params, ctx) => {
      requirePerson(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const spent = ctx.runtime.getAutomaticSwitchRuntime().adapters.get('claude')?.targetHold
      await sendKeptMessages(host, {
        ...params,
        caller: structuredSendCallerFor(ctx),
        operationId: createStructuredAgentSessionOperationId(randomUUID),
        workerActive:
          host.deps.hasActiveWorkerDispatch ?? (() => !!ctx.runtime.parts.orchestration.openedDb),
        spentUntil: spent && ((id, model) => spent(id, model, Date.now()))
      })
      return {}
    }
  })
]
