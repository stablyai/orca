import { resumeAccountErrors } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { randomUUID } from 'node:crypto'
import { KeptChatParams, UseAccountParams } from '#shared/rpc-contract/accounts/accounts-params'
import type { KeptChatAccount } from '#shared/rpc-contract/accounts/account-rpc-results'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '#shared/agent-session/failures/agent-session-write-notice-copy'
import {
  readAgentSessionFailureFact,
  waitsForChatAccount
} from '#shared/agent-session/failures/agent-session-failure'
import {
  claudeChatAccount,
  failedLogins
} from '../../../../claude/structured/launch/claude-chat-account'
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
} from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  requireInstalledStructuredHost,
  structuredSendCallerFor
} from '../structured-sessions/creation/structured-agent-session-gate'
import { continueKeptPane, keptPaneAccount, namedKeptAccount } from './kept-pane-account'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import { defineMethod, notShared, type RpcContext } from '../../core'

export type KeptSend = Extract<
  ReturnType<(typeof UseAccountParams)['parse']>,
  { sessionId: string }
> & {
  caller: StructuredAgentSessionCaller
  operationId: string
  workerActive: (sessionId: string) => boolean
  spentUntil?: (accountId: string | null, model: string | undefined) => number | null | undefined
}

function requirePerson(ctx: RpcContext): void {
  if (!isPersonRpcCaller(ctx)) {
    throw new Error('Only a person can choose the account of a chat.')
  }
}

const CHANGED = 'This chat or the selected account changed. Try again.'

/** Why the chat cannot run on the named account now. */
function accountBlock(
  host: StructuredAgentSessionHost,
  { sessionId, accountId, workerActive, spentUntil }: KeptSend
): string | undefined {
  const record = host.deps.store.getRecord(sessionId)
  const chat = record && claudeChatAccount(record)
  const account = accountId === null ? null : chat?.router.savedAccount(accountId)
  if (!chat || account === undefined || chat.router.hostSelection().hostPick?.id !== accountId) {
    return CHANGED
  }
  if (workerActive(sessionId) || host.deps.hasOpenDispatch?.(record)) {
    return AGENT_SESSION_WRITE_NOTICE_COPY.workerTaskOpen
  }
  if (account?.signedOutAt !== undefined) {
    return 'The selected account is signed out.'
  }
  const spent = spentUntil?.(accountId, record.options?.model) !== undefined
  return spent ? 'The selected account is out of usage.' : undefined
}

/** Ready to run on the selected account, or why not. Read in the chat's lane, right before the send. */
async function bindSelectedAccount(
  host: StructuredAgentSessionHost,
  input: KeptSend,
  row: QueuedMessageRow
): Promise<string | undefined> {
  const { sessionId, accountId } = input
  const record = host.deps.store.getRecord(sessionId)
  const session = host.moveSession(sessionId)
  const chat = record && claudeChatAccount(record)
  if (!record || !session || chat?.reason !== 'removed') {
    return CHANGED
  }
  const prior = session.restartSelection
  if (
    row.state !== 'returned' ||
    !waitsForChatAccount(row.returnedRejection) ||
    (record.stagedTargetSelection ?? row.targetSelection ?? { agent: 'claude' }).agent !==
      'claude' ||
    session.child ||
    host.reads.agentStarting(sessionId) ||
    moving.has(session.journal) ||
    (prior &&
      (await session.journal.reads.submission(prior.messageId))?.dispatchState === 'pending') ||
    (await session.journal.queuedMessages.editHeld(row.messageId))
  ) {
    return CHANGED
  }
  const block = accountBlock(host, input)
  if (block) {
    return block
  }
  const current = () =>
    chat.current() && (accountId === null || !!chat.router.savedAccount(accountId))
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
  const { sessionId } = input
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
  // Another press sent it, and that one's followers are its own.
  if (sent.value.clientMessageId !== input.operationId) {
    return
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
    for (const { messageId, fingerprint } of followers) {
      if (
        !queue ||
        accountBlock(host, input) ||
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
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: KeptChatParams,
    handler: async (params, ctx): Promise<KeptChatAccount | null> => {
      requirePerson(ctx)
      if ('paneKey' in params) {
        const account = await keptPaneAccount(ctx.runtime, params.paneKey)
        const start = ctx.runtime.parts.records.paneStarts.startStatuses.peek(params.paneKey)
        return account?.state !== 'signed_in' ||
          (start?.status === 'failed' && start.reason === resumeAccountErrors.signed_out)
          ? account
          : null
      }
      const { sessionId, messageId } = params
      const host = await requireInstalledStructuredHost(ctx, sessionId, true)
      const record = host.deps.store.getRecord(sessionId)
      const chat = record && claudeChatAccount(record)
      if (!chat || chat.accountId === null) {
        return null
      }
      const removed = chat.reason === 'removed'
      // For a removed account, what matters is the selected one, which its message would run on.
      const selected = chat.router.hostSelection().hostPick?.id ?? null
      const accountId = removed ? selected : chat.accountId
      const account = accountId === null ? undefined : chat.router.savedAccount(accountId)
      // A start can report a sign-out the account has no saved mark for yet; a later sign-in ends it.
      const failed = failedLogins.get(sessionId)
      const journal = host.moveSession(sessionId)?.journal
      const card = removed ? undefined : await journal?.queuedMessages.get(messageId)
      const own = readAgentSessionFailureFact(card?.returnedRejection)?.keptAccount === 'signed_out'
      const sent = own && (await journal?.reads.submission(card?.consumedAs ?? messageId))
      const signedOut =
        account &&
        (account.signedOutAt !== undefined ||
          (failed?.accountId === accountId && failed.at > account.lastAuthenticatedAt) ||
          // One from before the chat's last start is about the account it ran on then.
          (sent &&
            sent.submittedAt > account.lastAuthenticatedAt &&
            sent.fence >= (record.launchedAccount?.fence ?? 0)))
      if (!signedOut && !removed) {
        return null
      }
      return namedKeptAccount(ctx.runtime, signedOut ? 'signed_out' : 'removed', chat, accountId)
    }
  }),
  defineMethod({
    name: 'accounts.useAccount',
    ...notShared('accounts-admin'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: UseAccountParams,
    handler: async (params, ctx) => {
      requirePerson(ctx)
      const { adapters } = ctx.runtime.parts.usageLimits.getAutomaticSwitchRuntime()
      const spent = adapters.get('claude')?.targetHold
      if ('paneKey' in params) {
        const full = spent?.(params.accountId, undefined, Date.now()) !== undefined
        await continueKeptPane(ctx.runtime, params, full)
        return {}
      }
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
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
