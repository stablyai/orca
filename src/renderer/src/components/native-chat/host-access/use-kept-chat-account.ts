import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { watchProviderAccounts } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  isKeptAccountFailure,
  readAgentSessionFailureFact
} from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalSubmissionReturnedToCard } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'

// The host's start waits up to two minutes for the first message to be taken.
const FOLLOW_TIMEOUT_MS = 130_000

const watchKey = (value: unknown): string => JSON.stringify(value) ?? ''

/** Changes with the chat host's Claude accounts, so a sign-in anywhere is seen. */
function useClaudeAccountsKey(target: RuntimeClientTarget, watching: boolean): string {
  const local = useAppStoreKeyWhen(
    watching && target.kind === 'local',
    'settings',
    (settings) =>
      watchKey([
        settings?.claudeManagedAccounts,
        settings?.activeClaudeManagedAccountIdsByRuntime,
        settings?.managedAccountDisplayNames
      ]),
    ''
  )
  const environmentId = watching && target.kind === 'environment' ? target.environmentId : null
  const [remote, setRemote] = useState('')
  useEffect(() => {
    if (environmentId === null) {
      return
    }
    const watcher = watchProviderAccounts(
      { kind: 'environment', environmentId },
      {
        onSnapshot: ({ claude }) =>
          setRemote(watchKey([claude.accounts, claude.activeAccountIdsByRuntime])),
        onError: () => {}
      }
    )
    return () => watcher.close()
  }, [environmentId])
  return target.kind === 'local' ? local : remote
}

/** Undefined until the host answers and where it cannot; null once the chat can run again. */
function useKeptAccountAnswer(
  target: RuntimeClientTarget,
  sessionId: string,
  failures: string,
  attempt: number
): { failures: string; account: KeptChatAccount | null | undefined } | null {
  const accounts = useClaudeAccountsKey(target, failures !== '')
  const [answer, setAnswer] = useState<{
    sessionId: string
    failures: string
    account: KeptChatAccount | null | undefined
  } | null>(null)
  useEffect(() => {
    if (failures === '') {
      return
    }
    let cancelled = false
    const settle = (account: KeptChatAccount | null | undefined): void => {
      if (!cancelled) {
        setAnswer({ sessionId, failures, account })
      }
    }
    void callRuntimeRpc(target, 'accounts.keptChat', { sessionId }).then(settle, () =>
      settle(undefined)
    )
    return () => {
      cancelled = true
    }
  }, [target, sessionId, failures, accounts, attempt])
  return failures !== '' && answer?.sessionId === sessionId ? answer : null
}

export type KeptChat = {
  /** What the line above the message box says; null draws none. */
  account: KeptChatAccount | null
  sending: boolean
  send: () => void
  /** `stuck`: nothing can be sent yet. `ready`: the messages wait for their own Send. */
  messages: 'stuck' | 'ready' | undefined
}

/** A chat whose own account is gone or signed out, while a message waits for it. */
export function useKeptChatAccount(input: {
  target: RuntimeClientTarget
  sessionId: string
  cards: readonly QueuedMessageCard[]
  steer: (messageId: string) => Promise<void>
}): KeptChat {
  const { target, sessionId, cards, steer } = input
  const failed = cards.filter(
    ({ state, returnedRejection }) =>
      state === 'returned' &&
      (isKeptAccountFailure(returnedRejection) ||
        readAgentSessionFailureFact(returnedRejection)?.kind === 'notSignedIn')
  )
  const held = failed.filter((card) => isKeptAccountFailure(card.returnedRejection))
  const failures = failed.map((card) => card.messageId).join('\n')
  const [attempt, setAttempt] = useState(0)
  const answer = useKeptAccountAnswer(target, sessionId, failures, attempt)
  const [moving, setMoving] = useState<{ sessionId: string; account: KeptChatAccount } | null>(null)
  const current = moving?.sessionId === sessionId ? moving.account : null
  const account = failed.length > 0 ? (current ?? answer?.account ?? null) : null
  const first = held[0] ?? failed[0]
  const send = (): void => {
    if (current || account?.state !== 'removed' || !first) {
      return
    }
    const { accountId } = account
    const { messageId } = first
    setMoving({ sessionId, account })
    void runWithFinally(
      async () => {
        await callRuntimeRpc(target, 'accounts.useAccount', { sessionId, accountId })
        await steer(messageId)
        await callRuntimeRpc(
          target,
          'accounts.useAccount',
          { sessionId, accountId, sent: messageId },
          { timeoutMs: FOLLOW_TIMEOUT_MS }
        )
      },
      () => {
        setMoving(null)
        setAttempt((count) => count + 1)
      }
    ).catch((error: unknown) => toast.error(errorMessage(error)))
  }
  // Until the host answers for a new failure, a held message already reads as not sent.
  const waiting = held.some((card) => !answer?.failures.includes(card.messageId))
  return {
    account,
    sending: current !== null,
    send,
    messages:
      account || waiting
        ? 'stuck'
        : held.length > 0 && answer?.account === null
          ? 'ready'
          : undefined
  }
}

/** The transcript without the failures the message box already speaks for. */
export function useSessionWithoutKeptFailures(
  session: NativeChatLiveSession,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  kept: KeptChat
): NativeChatLiveSession {
  const rows = rowsBesideStreamedText(items)
  const lineShown = kept.account !== null
  const failures = useMemo(
    () =>
      new Set(
        rows.flatMap(({ body, itemId }) =>
          body.kind === 'status' &&
          (isKeptAccountFailure(body.failure) ||
            (lineShown && readAgentSessionFailureFact(body.failure)?.kind === 'notSignedIn'))
            ? [itemId]
            : []
        )
      ),
    [rows, lineShown]
  )
  const latest = submissions.at(-1)
  // A failure with no waiting message, as a command's, has only its row to say so.
  const told =
    kept.messages !== undefined ||
    latest?.dispatchState !== 'rejected' ||
    agentJournalSubmissionReturnedToCard(latest)
  const hides = failures.size > 0 && told
  return useMemo(
    () =>
      hides
        ? { ...session, messages: session.messages.filter(({ id }) => !failures.has(id)) }
        : session,
    [hides, failures, session]
  )
}
