import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { runWithFinally } from '@/lib/run-with-finally'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { hostSettingsChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { readLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { waitsForChatAccount } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type {
  AgentJournalRenderItem as Item,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import type { KeptChatAccount } from '../../../../../shared/rpc-contract/accounts/account-rpc-results'
import type { RpcSendParams } from '../../../../../shared/rpc-contract/rpc-send-params'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { KEPT_CLAUDE_CREATE } from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { StructuredAgentSessionQueuedMessagesController } from '../queue/use-structured-agent-session-queued-messages'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'

// The host's start waits up to two minutes for the first message to be taken.
const SEND_TIMEOUT_MS = 130_000
const NONE: ReadonlySet<string> = new Set()

/** Whether this host can keep Claude conversations on their account at all. */
export function offersKeptAccounts(target: RuntimeClientTarget): boolean {
  const capabilities =
    target.kind === 'local'
      ? readLocalRuntimeCapabilities()
      : lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(target.environmentId))?.capabilities
  return capabilities?.includes(KEPT_CLAUDE_CREATE) === true
}

/** Whether chats on this host can keep an account: everything below rests while they cannot. */
function useKeepsAccounts(target: RuntimeClientTarget, agent: string): boolean {
  const local = target.kind === 'local'
  // A Keep saved by another version switches nothing on: the host has to offer it.
  const offered = agent === 'claude' && offersKeptAccounts(target)
  const kept = useAppStoreKeyWhen(
    offered && local,
    'settings',
    (settings) => settings?.activeClaudeManagedAccountIdsByRuntime?.hostPick?.keep === true,
    false
  )
  return offered && (kept || !local)
}

/** Changes with the chat host's Claude accounts, so a sign-in anywhere is seen. */
function useClaudeAccountsKey(target: RuntimeClientTarget, watching: boolean): string {
  const local = useAppStoreKeyWhen(
    watching && target.kind === 'local',
    'settings',
    (s) =>
      JSON.stringify([
        s?.claudeManagedAccounts,
        s?.activeClaudeManagedAccountIdsByRuntime,
        s?.managedAccountDisplayNames
      ]),
    ''
  )
  const [remote, setRemote] = useState(0)
  useEffect(() => {
    if (!watching || target.kind === 'local') {
      return
    }
    // Its accounts stream would make it read usage.
    const host = toRuntimeExecutionHostId(target.environmentId)
    return hostSettingsChanged.on(() => setRemote((changes) => changes + 1), host)
  }, [watching, target])
  return target.kind === 'local' ? local : String(remote)
}

type Subject = RpcSendParams<'accounts.keptChat'>
type Answer = { subject: Subject; account: KeptChatAccount | null | undefined }
const keyOf = (subject: Subject): string =>
  'paneKey' in subject ? subject.paneKey : subject.messageId

/** `account` is undefined where the host could not answer, and null once it can run again. */
export function useKeptAccountAnswer(
  target: RuntimeClientTarget,
  /** Stable while it names the same message or pane; null asks nothing. */
  subject: Subject | null,
  attempt: unknown
): Answer | null {
  const accounts = useClaudeAccountsKey(target, subject !== null)
  const [answer, setAnswer] = useState<Answer | null>(null)
  useEffect(() => {
    if (!subject) {
      return
    }
    let cancelled = false
    const settle = (account: Answer['account']): void => {
      if (!cancelled) {
        setAnswer({ subject, account })
      }
    }
    void callRuntimeRpc(target, 'accounts.keptChat', subject).then(settle, () => settle(undefined))
    return () => {
      cancelled = true
    }
  }, [target, subject, accounts, attempt])
  return subject && answer && keyOf(answer.subject) === keyOf(subject) ? answer : null
}

export type KeptChat = {
  /** What the line above the message box says; null draws none. */
  account: KeptChatAccount | null
  sending: boolean
  send: () => void
  /** The messages that line speaks for: they show no error of their own. */
  covered: ReadonlySet<string>
  /** Whether those can be sent by their own Send; `notSent` while they cannot and are all there is. */
  sendable: boolean
  notSent: boolean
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
  const { waiting, own } = useMemo(() => {
    if (!keeps) {
      return { waiting: NONE, own: NONE }
    }
    const [own, waiting] = [new Set<string>(), new Set<string>()]
    for (const card of cards) {
      const why = card.state === 'returned' && waitsForChatAccount(card.returnedRejection)
      for (const held of why === 'kept' ? [own, waiting] : why ? [waiting] : []) {
        held.add(card.messageId)
      }
    }
    return { own, waiting }
  }, [keeps, cards])
  const [first] = waiting
  const [attempt, setAttempt] = useState(0)
  const subject = useMemo(
    () => (first === undefined ? null : { sessionId, messageId: first }),
    [sessionId, first]
  )
  const answer = useKeptAccountAnswer(target, subject, attempt)
  const [pressed, setPressed] = useState<{ sessionId: string; account: KeptChatAccount }>()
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
        setPressed(undefined)
        setAttempt((count) => count + 1)
      }
    ).catch((error: unknown) => toast.error(errorMessage(error)))
  }
  // Without the line a message keeps its error, unless it only waited for the chat's own account.
  const covered = account ? waiting : answer && answer.account === undefined ? NONE : own
  const sendable = answer?.account === null && !sending
  return {
    account,
    sending: sending !== null,
    send,
    covered,
    sendable,
    notSent: !sendable && covered.size > 0 && covered.size === cards.length
  }
}

type Journal = { journalItems: readonly Item[]; submissions: readonly AgentJournalSubmission[] }

/** The transcript without the failures the message box spoke for. */
export function useSessionWithoutKeptFailures(
  session: NativeChatLiveSession,
  { journalItems, submissions }: Journal,
  { account, covered, sendable }: KeptChat
): NativeChatLiveSession {
  const rows = rowsBesideStreamedText(journalItems)
  const replaced = useMemo(() => {
    let next = 0
    return account || sendable
      ? rows.flatMap(({ body, itemId, sequence }) => {
          // Both are in journal order; the row a failed start leaves follows the send it was for.
          while ((submissions[next]?.submittedSequence ?? sequence) < sequence) {
            next += 1
          }
          const sent = submissions[next - 1]
          const card = sent?.keptAsQueuedMessageId ?? sent?.queuedMessageId
          const failed = body.kind === 'status' && waitsForChatAccount(body.failure)
          return failed && card && covered.has(card) ? [itemId] : []
        })
      : []
  }, [covered, rows, submissions, account, sendable])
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
