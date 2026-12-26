import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { watchProviderAccounts } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { waitsForChatAccount } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { KEPT_CLAUDE_CREATE } from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { StructuredAgentSessionQueuedMessagesController } from '../queue/use-structured-agent-session-queued-messages'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'

// The host's start waits up to two minutes for the first message to be taken.
const SEND_TIMEOUT_MS = 130_000
const NONE: ReadonlySet<string> = new Set()

/** Whether chats on this host can keep an account: everything below rests while they cannot. */
function useKeepsAccounts(target: RuntimeClientTarget, agent: string): boolean {
  const claude = agent === 'claude'
  const local = useAppStoreKeyWhen(
    claude && target.kind === 'local',
    'settings',
    (settings) => settings?.activeClaudeManagedAccountIdsByRuntime?.hostPick?.keep === true,
    false
  )
  const paired = useRuntimeHostStatusViewSelector(
    claude && target.kind === 'environment' ? target.environmentId : null,
    (entry) => lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(KEPT_CLAUDE_CREATE) === true
  )
  return claude && (target.kind === 'local' ? local : paired)
}

const accountsKey = (...facts: unknown[]): string => JSON.stringify(facts)

/** Changes with the chat host's Claude accounts, so a sign-in anywhere is seen. */
function useClaudeAccountsKey(target: RuntimeClientTarget, watching: boolean): string {
  const local = useAppStoreKeyWhen(
    watching && target.kind === 'local',
    'settings',
    (s) =>
      accountsKey(
        s?.claudeManagedAccounts,
        s?.activeClaudeManagedAccountIdsByRuntime,
        s?.managedAccountDisplayNames
      ),
    ''
  )
  const [remote, setRemote] = useState('')
  useEffect(() => {
    if (!watching || target.kind === 'local') {
      return
    }
    const watcher = watchProviderAccounts(target, {
      onSnapshot: ({ claude }) =>
        setRemote(accountsKey(claude.accounts, claude.activeAccountIdsByRuntime)),
      onError: () => {}
    })
    return () => watcher.close()
  }, [watching, target])
  return target.kind === 'local' ? local : remote
}

type Answer = { sessionId: string; messageId: string; account: KeptChatAccount | null | undefined }

/** `account` is undefined where the host could not answer, and null once the chat can run again. */
function useKeptAccountAnswer(
  target: RuntimeClientTarget,
  sessionId: string,
  messageId: string | undefined,
  attempt: number
): Answer | null {
  const accounts = useClaudeAccountsKey(target, messageId !== undefined)
  const [answer, setAnswer] = useState<Answer | null>(null)
  useEffect(() => {
    if (messageId === undefined) {
      return
    }
    let cancelled = false
    const settle = (account: Answer['account']): void => {
      if (!cancelled) {
        setAnswer({ sessionId, messageId, account })
      }
    }
    void callRuntimeRpc(target, 'accounts.keptChat', { sessionId, messageId }).then(settle, () =>
      settle(undefined)
    )
    return () => {
      cancelled = true
    }
  }, [target, sessionId, messageId, accounts, attempt])
  return messageId !== undefined && answer?.sessionId === sessionId ? answer : null
}

export type KeptChat = {
  /** What the line above the message box says; null draws none. */
  account: KeptChatAccount | null
  sending: boolean
  send: () => void
  /** The messages that line speaks for: they show no error of their own. */
  covered: ReadonlySet<string>
  /** Whether those can be sent by their own Send. */
  sendable: boolean
}

/** A chat whose own account is gone or signed out, while a message waits for it. */
export function useKeptChatAccount(input: {
  target: RuntimeClientTarget
  agent: string
  sessionId: string
  queue: Pick<StructuredAgentSessionQueuedMessagesController, 'cards' | 'shown'>
}): KeptChat {
  const { target, sessionId } = input
  const { cards, shown } = input.queue
  const keeps = useKeepsAccounts(target, input.agent)
  const waiting = useMemo(() => {
    const ids = keeps
      ? cards.flatMap((card) =>
          card.state === 'returned' && waitsForChatAccount(card.returnedRejection)
            ? [card.messageId]
            : []
        )
      : []
    return ids.length > 0 ? new Set(ids) : NONE
  }, [keeps, cards])
  const [first] = waiting
  const [attempt, setAttempt] = useState(0)
  const answer = useKeptAccountAnswer(target, sessionId, first, attempt)
  const [pressed, setPressed] = useState<Omit<Answer, 'messageId'> | null>(null)
  const sending = pressed?.sessionId === sessionId ? pressed.account : null
  const account = first === undefined ? null : (sending ?? answer?.account ?? null)
  const send = (): void => {
    if (sending || account?.state !== 'removed') {
      return
    }
    // What the person sees now, read before anything can change it.
    const messages = shown?.(waiting) ?? []
    setPressed({ sessionId, account })
    void runWithFinally(
      () =>
        callRuntimeRpc(
          target,
          'accounts.useAccount',
          { sessionId, accountId: account.accountId, messages },
          { timeoutMs: SEND_TIMEOUT_MS }
        ),
      () => {
        setPressed(null)
        setAttempt((count) => count + 1)
      }
    ).catch((error: unknown) => toast.error(errorMessage(error)))
  }
  // Undefined where the host could not say: those messages keep their own error and Retry.
  const told = answer === null || answer.account !== undefined
  return {
    account,
    sending: sending !== null,
    send,
    covered: told ? waiting : NONE,
    sendable: answer?.account === null && !sending
  }
}

/** The transcript without the failures the message box spoke for. */
export function useSessionWithoutKeptFailures(
  session: NativeChatLiveSession,
  items: readonly AgentJournalRenderItem[],
  { account, covered, sendable }: KeptChat
): NativeChatLiveSession {
  const rows = rowsBesideStreamedText(items)
  const replaced = useMemo(
    () =>
      // Only once the host answered: until then, and without an answer, the rows say it.
      covered.size === 0 || !(account || sendable)
        ? []
        : rows.flatMap(({ body, itemId }) => {
            const waits = body.kind === 'status' && waitsForChatAccount(body.failure)
            return waits === 'kept' || (waits && account) ? [itemId] : []
          }),
    [covered, rows, account, sendable]
  )
  // Their messages leave the box once sent; what was already told there does not come back here.
  const [told, setTold] = useState(NONE)
  if (replaced.some((id) => !told.has(id))) {
    setTold(new Set([...told, ...replaced]))
  }
  return useMemo(
    () =>
      told.size > 0
        ? { ...session, messages: session.messages.filter(({ id }) => !told.has(id)) }
        : session,
    [told, session]
  )
}
