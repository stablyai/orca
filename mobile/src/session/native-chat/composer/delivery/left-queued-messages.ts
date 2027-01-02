import { isSlashCommandDraft } from '#shared/native-chat/input/commands/native-chat-slash-commands'
import { isPlainRecord } from '#shared/validation/plain-record'
import { nativeChatQueueFollowUps } from '#shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { decodeDeviceStoreValue } from '../../../../device-store/device-store-value-codec'
import { deviceStoreDraftBackend, draftStoreKey } from '../../../../drafts/durable-draft-rows'
import type { PageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import { decodeHostStatusReply, readHostStatusReply } from '../../../../query/host-status-query'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { callAgentSession } from '../../agent-session/mobile-structured-agent-session-rpc'
import { sendMobileStructuredAgentSessionMessage } from '../../agent-session/mobile-structured-agent-session-send'
import {
  botQueueFollowUpsRead,
  nativeChatQueueFollowUpsRead
} from '../../preferences/mobile-native-chat-host-preference-operations'
import {
  parseSavedDrafts,
  type MobileNativeChatSavedDraft,
  type MobileNativeChatSavedQueuedSend
} from '../drafts/mobile-native-chat-saved-drafts'
import { queuedSendIdStands } from './mobile-native-chat-queued-send-id'
import { prepareMobileStructuredSendBody } from './mobile-structured-send-body'

const isSent = (
  { clientMessageId }: { clientMessageId?: unknown },
  sent: ReadonlySet<string>
): boolean => typeof clientMessageId === 'string' && sent.has(clientMessageId)

type SelfSending = MobileNativeChatSavedQueuedSend & { clientMessageId: string }

/** The messages at the front that need nothing from their chat. A command, a goal or another agent waits for it. */
function selfSending(
  draft: MobileNativeChatSavedDraft,
  sent: ReadonlySet<string>,
  refused: ReadonlySet<string>
): SelfSending[] {
  const ready: SelfSending[] = []
  // An unanswered send ahead of them, or a closed tab, is the chat's to settle; a group's member is asked in its room.
  if (
    !draft.sessionId ||
    draft.closedAt ||
    draft.inFlight.length > 0 ||
    isBotGroupMemberSession(draft.sessionId)
  ) {
    return ready
  }
  for (const message of draft.queued ?? []) {
    const { clientMessageId, goal, paused, targetSelection, text } = message
    if (isSent(message, sent)) {
      continue
    }
    if (
      paused ||
      goal ||
      targetSelection ||
      isSlashCommandDraft(text) ||
      !queuedSendIdStands(clientMessageId) ||
      refused.has(clientMessageId)
    ) {
      break
    }
    ready.push({ ...message, clientMessageId })
  }
  return ready
}

/** How the chat itself would send now: into the running turn, or behind it. */
export async function readSendTerms(client: RpcClient, sessionId: string, botChat: boolean) {
  const [status, history, options, own, bots] = await Promise.all([
    readHostStatusReply(client),
    callAgentSession(client, 'agentSession.history', { sessionId, direction: 'tail', limit: 1 }),
    callAgentSession(client, 'agentSession.options', { sessionId }).catch(() => null),
    nativeChatQueueFollowUpsRead.request(client),
    botChat ? botQueueFollowUpsRead.request(client) : null
  ])
  const fence = history.page.fence ?? (history.ok ? undefined : history.fence)
  const capabilities = decodeHostStatusReply(status)?.status?.capabilities ?? []
  const preference = nativeChatQueueFollowUpsRead.interpret(own)
  const botPreference = bots && botQueueFollowUpsRead.interpret(bots)
  const follows =
    (botPreference?.accepted ? botPreference.value : null) ??
    (preference.accepted ? preference.value : null) ??
    nativeChatQueueFollowUps(null)
  return typeof fence === 'number'
    ? {
        fence,
        takesSkills: capabilities.includes(AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY),
        keepsQueue: capabilities.includes(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY),
        queues: follows || options?.steering === 'queue'
      }
    : null
}

type LeftQueuedMessagesResult = { readonly retry: boolean }

type WaitState = 'waiting' | 'gone' | 'unreadable'

/**
 * Returns true when a transient failure stopped sending and Home should try again later.
 * Explicit refusals and missing/paused messages return false so nothing polls on permanent stops.
 */
async function sendInOrder(
  client: RpcClient,
  sessionId: string,
  botChat: boolean,
  messages: readonly SelfSending[],
  sent: Set<string>,
  refused: Set<string>,
  stillWaits: (id: string) => Promise<WaitState>
): Promise<boolean> {
  const terms = await readSendTerms(client, sessionId, botChat)
  if (!terms) {
    return true
  }
  for (const { alternate, clientMessageId, files, images, skills, text } of messages) {
    // Its chat may have been opened during the reads, and the message deleted, paused or edited there.
    const waiting = await stillWaits(clientMessageId)
    if (waiting !== 'waiting') {
      return waiting === 'unreadable'
    }
    const body = prepareMobileStructuredSendBody(
      text,
      [
        ...images.map(({ path }) => ({ path, previewUri: '' })),
        ...files.map(({ path }) => ({ kind: 'file' as const, path }))
      ],
      terms.takesSkills ? skills : []
    )
    if (!body.ok) {
      refused.add(clientMessageId)
      return false
    }
    let settledRefusal = false
    const outcome = await sendMobileStructuredAgentSessionMessage({
      client,
      sessionId,
      expectedRuntimeFence: terms.fence,
      text: body.wireText,
      attachments: body.imageAttachments,
      ...(terms.takesSkills ? { skills } : {}),
      ...(terms.keepsQueue && terms.queues !== (alternate === true)
        ? { delivery: 'queue-if-active' as const }
        : {}),
      clientMessageId,
      // It stays in its chat's queue, which says why when it is opened.
      onError: () => {},
      onSettledRefusal: () => {
        settledRefusal = true
      }
    })
    if (outcome !== 'accepted' && outcome !== 'queued') {
      if (settledRefusal) {
        refused.add(clientMessageId)
      }
      return outcome === 'unknown'
    }
    sent.add(clientMessageId)
  }
  return false
}

/** The saved row without what was sent, and with anything a newer page keeps there. */
function withoutSent(value: unknown, sent: ReadonlySet<string>): unknown {
  if (!isPlainRecord(value) || !isPlainRecord(value.chatDrafts)) {
    return value
  }
  const waits = (message: unknown) => !isPlainRecord(message) || !isSent(message, sent)
  return {
    ...value,
    chatDrafts: Object.fromEntries(
      Object.entries(value.chatDrafts).map(([tabId, draft]) => [
        tabId,
        isPlainRecord(draft) && Array.isArray(draft.queued)
          ? { ...draft, queued: draft.queued.filter(waits) }
          : draft
      ])
    )
  }
}

export type LeftChatWorkspace = {
  worktreeId: string
  /** Set when it is on a server its paired computer relays to. */
  executionHost?: ExecutionHostId
  botChat: boolean
}

/**
 * Sends what waits in one computer's chats that nobody has open. A chat may be opened meanwhile and send the
 * same message: both name it by the id saved with it, so the computer takes it once.
 */
export async function sendLeftQueuedMessages(args: {
  client: RpcClient
  store: PageDeviceStore
  workspaces: readonly LeftChatWorkspace[]
  /** Ids already sent, kept by the caller for as long as it lives. */
  sent: Set<string>
  /** Ids refused in this drain, skipped on backoff retries while staying in storage. */
  refused?: Set<string>
  /** Nothing holds that workspace's chats open, so its row may be written here. */
  mayTidy: (worktreeId: string) => boolean
}): Promise<LeftQueuedMessagesResult> {
  const { refused = new Set<string>(), sent, store, workspaces } = args
  const keys = workspaces.map(({ worktreeId }) => draftStoreKey('chat', worktreeId, ''))
  const read = await store.read('draft', keys)
  if (read.status !== 'ok') {
    return { retry: true }
  }
  let retry = false
  for (const [at, value] of read.values.entries()) {
    const drafts = value ? [...parseSavedDrafts(decodeDeviceStoreValue(value)).values()] : []
    if (drafts.some(({ queued }) => queued?.length)) {
      const row = deviceStoreDraftBackend(store, keys[at]!)
      const stillWaits = async (id: string): Promise<WaitState> => {
        const now = await row.read()
        if (!now.ok) {
          return 'unreadable'
        }
        return [...parseSavedDrafts(now.value).values()].some((draft) =>
          selfSending(draft, sent, refused).some(({ clientMessageId }) => clientMessageId === id)
        )
          ? 'waiting'
          : 'gone'
      }
      const workspaceRetry = await sendWorkspace(
        args.client,
        workspaces[at]!,
        drafts,
        sent,
        refused,
        stillWaits
      ).catch((error: unknown) => {
        console.warn('[home] a queued message is still waiting', error)
        return true
      })
      if (workspaceRetry) {
        retry = true
      }
      const gone = drafts.some((draft) => draft.queued?.some((message) => isSent(message, sent)))
      const { worktreeId } = workspaces[at]!
      if (gone && args.mayTidy(worktreeId)) {
        const latest = await row.read()
        if (!latest.ok) {
          retry = true
        } else if (args.mayTidy(worktreeId)) {
          // Asked again: a chat opened during the read may have saved since. One opened later reads after this write.
          const wrote = await row.write(withoutSent(latest.value, sent))
          if (!wrote) {
            retry = true
          }
        }
      }
    }
  }
  return { retry }
}

async function sendWorkspace(
  paired: RpcClient,
  { botChat, executionHost, worktreeId }: LeftChatWorkspace,
  drafts: readonly MobileNativeChatSavedDraft[],
  sent: Set<string>,
  refused: Set<string>,
  stillWaits: (id: string) => Promise<WaitState>
): Promise<boolean> {
  const chats = drafts.flatMap((draft) => {
    const messages = selfSending(draft, sent, refused)
    return messages.length > 0 ? [{ sessionId: draft.sessionId, messages }] : []
  })
  if (chats.length === 0) {
    return false
  }
  const client = executionHost ? scopeRpcClientToExecutionHost(paired, executionHost) : paired
  const { tabs } = await callAgentSession(client, 'session.tabs.list', {
    worktree: `id:${worktreeId}`
  })
  // One closed since waits for a tap, and a terminal's agent may be asking something the text would answer.
  const open = tabs.flatMap((tab) => (tab.type === 'agent-session' ? [tab.sessionId] : []))
  let retry = false
  for (const { messages, sessionId } of chats) {
    if (sessionId && open.includes(sessionId)) {
      try {
        if (await sendInOrder(client, sessionId, botChat, messages, sent, refused, stillWaits)) {
          retry = true
        }
      } catch (error: unknown) {
        retry = true
        console.warn('[home] a queued message is still waiting', error)
      }
    }
  }
  return retry
}
