import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { hostSettingsChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { readLocalRuntimeCapabilities } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import type {
  AgentJournalRenderItem as Item,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  createKeptChatAccountHooks,
  KEPT_SEND_TIMEOUT_MS,
  KEPT_START_TIMEOUT_MS,
  type KeptChat
} from '../../../../../shared/agent-session/view/kept-chat-account-hooks'
import type { RpcSendParams } from '../../../../../shared/rpc-contract/rpc-send-params'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { KEPT_CLAUDE_CREATE } from '../../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import type { StructuredAgentSessionQueuedMessagesController } from '../queue/use-structured-agent-session-queued-messages'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'

const { useKeptChat, useKeptFailureRows, useKeptPane, useKeptWaiting } = createKeptChatAccountHooks(
  { useEffect, useMemo, useRef, useState }
)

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

function useAsk(target: RuntimeClientTarget) {
  return useCallback(
    (subject: Subject) => callRuntimeRpc(target, 'accounts.keptChat', subject),
    [target]
  )
}

/** A terminal whose own account is gone or signed out; `asked` changes with what it last failed on. */
export function useKeptPaneAccount({
  target,
  asked,
  ...pane
}: Pick<Parameters<typeof useKeptPane>[0], 'pane' | 'asked' | 'onError'> & {
  target: RuntimeClientTarget
}): ReturnType<typeof useKeptPane> {
  return useKeptPane({
    ...pane,
    asked: `${asked}:${useClaudeAccountsKey(target, true)}`,
    ask: useAsk(target),
    use: (press) =>
      callRuntimeRpc(target, 'accounts.useAccount', press, { timeoutMs: KEPT_START_TIMEOUT_MS })
  })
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
  const held = useKeptWaiting(cards, useKeepsAccounts(target, input.agent), sessionId)
  return useKeptChat({
    held,
    cards,
    accounts: useClaudeAccountsKey(target, held.subject !== null),
    ask: useAsk(target),
    use: (press) =>
      callRuntimeRpc(target, 'accounts.useAccount', press, { timeoutMs: KEPT_SEND_TIMEOUT_MS }),
    shown: (ids) => shown?.(ids) ?? [],
    onError: (error) => toast.error(errorMessage(error))
  })
}

type Journal = { journalItems: readonly Item[]; submissions: readonly AgentJournalSubmission[] }

/** The transcript without the failures the message box spoke for. */
export function useSessionWithoutKeptFailures(
  session: NativeChatLiveSession,
  { journalItems, submissions }: Journal,
  kept: KeptChat
): NativeChatLiveSession {
  const told = useKeptFailureRows(rowsBesideStreamedText(journalItems), submissions, kept)
  return useMemo(
    () =>
      told.size > 0
        ? { ...session, messages: session.messages.filter(({ id }) => !told.has(id)) }
        : session,
    [told, session]
  )
}
