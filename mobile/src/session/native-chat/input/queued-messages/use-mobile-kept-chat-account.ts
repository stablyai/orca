import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import * as z from 'zod'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import {
  createKeptChatAccountHooks,
  KEPT_SEND_TIMEOUT_MS,
  KEPT_START_TIMEOUT_MS,
  shownQueuedMessages
} from '../../../../../../src/shared/agent-session/view/kept-chat-account-hooks'
import { rowsBesideStreamedText } from '../../../../../../src/shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { RpcSendParams } from '../../../../../../src/shared/rpc-contract/rpc-send-params'
import { useHostProfile } from '../../../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../../../host-descriptors/use-host-display'
import { useWorkspaceExecutionHost } from '../../../../navigation/workspace-execution-host'
import { subscribeAccountsSnapshots } from '../../../../accounts/accounts-snapshot-stream'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  bindDeferredRpcOperation,
  defineRpcOperation
} from '../../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../../transport/rpc/rpc-operation-result-reader'
import type { MobileSessionGroups } from '../../../mobile-session-groups'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { MobileStructuredQueuedMessageControls } from './use-mobile-structured-queued-message-controls'

const { useKeptChat, useKeptFailureRows, useKeptPane, useKeptWaiting } = createKeptChatAccountHooks(
  { useEffect, useMemo, useRef, useState }
)

export type MobileKeptPane = ReturnType<typeof useKeptPane> & { hostName: string | null }

const keptChat = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.kept-chat',
    method: 'accounts.keptChat',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'kept-chat-account',
      z
        .looseObject({
          state: z.enum(['removed', 'signed_out', 'signed_in']),
          accountId: z.string().nullable(),
          label: z.string().optional(),
          conversationId: z.string().optional()
        })
        .nullable()
    )
  })
)

const sendOnAccount = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'accounts.use-account',
    method: 'accounts.useAccount',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('used', z.unknown())
  })
)

/** Changes with the computer's Claude accounts while a message waits for one, and when the app comes back. */
function useClaudeAccountsKey(accountsHost: RpcClient | null, watching: boolean): string {
  const [accounts, setAccounts] = useState('')
  const [returns, setReturns] = useState(0)
  useEffect(() => {
    if (!watching) {
      return
    }
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        setReturns((count) => count + 1)
      }
    })
    const unsubscribe =
      accountsHost &&
      subscribeAccountsSnapshots(accountsHost, {
        onSnapshot: ({ claude }) => setAccounts(JSON.stringify(claude)),
        onInvalidSnapshot: () => {},
        onStreamError: () => {}
      })
    return () => {
      foreground.remove()
      unsubscribe?.()
    }
  }, [accountsHost, watching])
  return `${returns}:${accounts}`
}

function useKeptAccountCalls(client: RpcClient | null, timeoutMs: number) {
  return {
    ask: useCallback(
      async (subject: RpcSendParams<'accounts.keptChat'>) =>
        client ? keptChat.interpret(await keptChat.request(client, subject)) : null,
      [client]
    ),
    use: async (press: RpcSendParams<'accounts.useAccount'>) =>
      client && sendOnAccount.interpret(await sendOnAccount.request(client, press, { timeoutMs }))
  }
}

/** The terminal on screen while its Claude conversation's own account is gone or signed out. */
export function useMobileKeptPaneAccount(
  controller: Pick<
    MobileSessionGroups,
    'route' | 'connection' | 'selection' | 'nativeChat' | 'hostFeatures' | 'bulkClose' | 'feedback'
  >
): MobileKeptPane {
  const { client, connState, pairedHostClient } = controller.connection
  const { activeSessionTab: tab } = controller.selection
  const { worktreeId } = controller.route
  const { isPendingTerminalRecoveryParked, pendingTerminalAnswered } = controller.bulkClose
  const { agentStatus, launchAgent, parentTabId, leafId, terminal } =
    tab?.type === 'terminal' ? tab : {}
  const failed = agentStatus?.mainAgent
  // A start its computer refused has no terminal yet; a running Claude says that its login failed.
  const stuck = terminal
    ? !controller.nativeChat.showNativeChat &&
      failed?.outcome === 'failure' &&
      failed.failure?.error === 'authentication_failed'
    : terminal === null && pendingTerminalAnswered
  const watched =
    stuck &&
    connState === 'connected' &&
    controller.hostFeatures.agentSessionHostSupport?.keepsAccounts === true &&
    (agentStatus?.agentType ?? launchAgent) === 'claude'
  const pane = useMemo(
    () =>
      watched && parentTabId && leafId ? { worktreeId, paneKey: `${parentTabId}:${leafId}` } : null,
    [watched, worktreeId, parentTabId, leafId]
  )
  const accounts = useClaudeAccountsKey(client === pairedHostClient ? client : null, pane !== null)
  const profile = useHostProfile(controller.route.hostId)
  const { title } = useHostDisplay(profile)
  // The phone lacks the name of another server that runs this workspace.
  const hostName = useWorkspaceExecutionHost() === undefined && profile ? title : null
  const kept = useKeptPane({
    pane,
    asked: JSON.stringify([
      terminal,
      failed?.stateStartedAt,
      isPendingTerminalRecoveryParked,
      accounts
    ]),
    ...useKeptAccountCalls(client, KEPT_START_TIMEOUT_MS),
    onError: (error) => controller.feedback.showToast(errorMessage(error))
  })
  return { ...kept, hostName }
}

/** The queue and transcript of a chat whose own account is gone or signed out, as desktop shows them. */
export function useMobileKeptChatAccount(input: {
  /** The chat's computer can keep a chat on its account and is reachable. */
  keeps: boolean
  client: RpcClient | null
  pairedHostClient: RpcClient | null
  sessionId: string | null
  queued: MobileStructuredQueuedMessageControls
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  journal: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  }
  messages: NativeChatMessage[]
  onError: (message: string) => void
}): { queued: MobileStructuredQueuedMessageControls; messages: NativeChatMessage[] } {
  const { client, sessionId, queued, queuedMessages, messages } = input
  const held = useKeptWaiting(queued.cards, input.keeps, sessionId)
  const kept = useKeptChat({
    held,
    cards: queued.cards,
    // A chat another server runs has no account stream here.
    accounts: useClaudeAccountsKey(
      client === input.pairedHostClient ? client : null,
      held.subject !== null
    ),
    ...useKeptAccountCalls(client, KEPT_SEND_TIMEOUT_MS),
    shown: (ids) => shownQueuedMessages(queuedMessages, ids, sessionId ?? ''),
    onError: (error) => input.onError(errorMessage(error))
  })
  const told = useKeptFailureRows(
    rowsBesideStreamedText(input.journal.items),
    input.journal.submissions,
    kept
  )
  const { covered, sendable } = kept
  const cards = useMemo(
    () =>
      covered.size === 0
        ? queued.cards
        : queued.cards.map((card): MobileQueuedMessageCard =>
            covered.has(card.messageId)
              ? { ...card, needsAttention: false, caption: null, ...(!sendable && { stuck: true }) }
              : card
          ),
    [covered, sendable, queued.cards]
  )
  return {
    queued: {
      ...queued,
      cards,
      // Left out without a line, so a streamed reply redraws nothing for it.
      ...((kept.account || kept.notSent) && { kept }),
      ...(kept.notSent && { pause: null, sendAll: undefined })
    },
    messages: useMemo(
      () => (told.size > 0 ? messages.filter(({ id }) => !told.has(id)) : messages),
      [told, messages]
    )
  }
}
