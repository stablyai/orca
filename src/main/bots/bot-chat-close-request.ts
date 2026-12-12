// `orca bot chats close`: ends one of a bot's side chats on request. It closes the way a finished
// side chat closes on its own: its history stays, it takes no mail, and its Runs go to the Home Chat.
import { isQueuedAgentJournalSubmission } from '../../shared/agent-session/requests/agent-session-queued-submission'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomeOfSession } from '../../shared/bots/bot-home-of'
import type { BotChatCloseOutcome } from '../../shared/bots/bot-chat-row'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { canonicalOrcaSessionId } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botChatMailReach } from '../runtime/rpc/methods/bots-chat-reach'
import { isThreadLinkedChat } from './bot-finished-chat-close'
import { readSideChatRuns, sideChatBoundAutomations } from './bot-side-chat-active-runs'

const rootOf = (id: string) => (isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id)

const refused = (chatId: string, title: string | null, reason: string): BotChatCloseOutcome => ({
  chatId,
  title,
  closed: false,
  reason
})

/** Closes `chatId` unless it is a Home Chat, the asking chat, a thread's chat, holds an open item
 *  or running workers/automations (unless `force`), or has a turn running or queued.
 *  `callerSessionId` is the chat asking, refused so a turn never ends its own chat. */
export async function closeBotChatOnRequest(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chatId: string,
  callerSessionId: string | null,
  force = false
): Promise<BotChatCloseOutcome> {
  const reach = await botChatMailReach(runtime, bot, chatId)
  if (reach.kind === 'closed') {
    return { chatId, title: null, closed: true, already: true }
  }
  if (reach.kind !== 'reachable' || !isOrcaSessionId(chatId)) {
    return refused(chatId, null, `${bot.name} has no open chat ${chatId} on this computer.`)
  }
  const { title, sessionId } = reach
  const host = getStructuredAgentSessionHost()
  const store = readAgentSessionRecordStore()
  if (!host || host.deps.store.readOnly || !store || !isOrcaSessionId(sessionId)) {
    return refused(chatId, title, 'Chats cannot be closed on this computer right now.')
  }
  const root = rootOf(sessionId)
  if (botHomeOfSession(bot, root, rootOf) !== null) {
    return refused(chatId, title, 'It is a Home Chat. `orca bot new-chat` replaces one.')
  }
  if (callerSessionId && isOrcaSessionId(callerSessionId) && rootOf(callerSessionId) === root) {
    return refused(chatId, title, 'It is the chat asking. Close it from another chat.')
  }
  if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(root)) {
    return refused(chatId, title, 'It is a room member’s chat. Its room closes it.')
  }
  const ids = [...new Set([root, sessionId, chatId])]
  if (isThreadLinkedChat(runtime, ids)) {
    return refused(chatId, title, 'It answers a Slack, GitHub or Linear thread.')
  }
  const fromIds = ids.filter(isOrcaSessionId)
  const readOwed = (): { runs: number; automations: boolean } => {
    const orchDb = runtime.getExistingOrchestrationDb?.() ?? runtime.getOrchestrationDb()
    return {
      runs: readSideChatRuns(orchDb, fromIds).runIds.length,
      automations: sideChatBoundAutomations(
        runtime.listAutomations?.() ?? [],
        bot.id,
        new Set(ids)
      ).some((a) => a.enabled)
    }
  }
  let itemsRev: unknown
  if (!force) {
    if (runtime.botItems?.existingStore) {
      itemsRev = runtime.botItems.itemWrites?.value
      try {
        const items = await runtime.botItems.existingStore()
        // No items store yet (a fresh profile) means no open items, not a failed read.
        if (items) {
          const held = await items.chatsHoldingItems(bot.id, ids).catch(() => null)
          if (!held) {
            return refused(
              chatId,
              title,
              'Could not check its items. Close it once they can be read.'
            )
          }
          if (held.withOpenItems.length > 0) {
            return refused(
              chatId,
              title,
              'It still holds open items. Close them first, or pass --force to close it anyway.'
            )
          }
        }
      } catch {
        return refused(chatId, title, 'Could not check its items. Close it once they can be read.')
      }
    }
    let owed: { runs: number; automations: boolean } | null = null
    try {
      owed = readOwed()
    } catch {
      owed = null
    }
    if (!owed) {
      return refused(
        chatId,
        title,
        'Could not check its running workers. Close it once they can be read.'
      )
    }
    if (owed.runs > 0 || owed.automations) {
      return refused(
        chatId,
        title,
        'It still has running workers or chat-bound automations. Wait for them, or pass --force to close it anyway.'
      )
    }
  }
  const busy = 'A turn is running or queued in it. Close it once it is idle.'
  // A chat with no agent up can still hold a queued message that would start one.
  if (!host.hasSession(sessionId)) {
    const queued = await host
      .journalReads(sessionId)
      .then((reads) => reads.input({ kind: 'recoverable-submissions' }))
      .then(({ submissions }) => submissions.some(isQueuedAgentJournalSubmission))
      .catch(() => true)
    if (queued) {
      return refused(chatId, title, busy)
    }
  }
  const stillThisSession = () => {
    const live = resolveLineageRunningSession(store, sessionId)
    return live.kind === 'here' && live.sessionId === sessionId
  }
  let admissionRefused = false
  let admissionReason: string | undefined
  const outcome = await closeStructuredAgentSessionChild(sessionId, {
    runtime,
    // A manual close retires the tab on purpose; only automatic closes require it backgrounded.
    closesHeldTab: true,
    admitClose: (work) => {
      admissionReason = undefined
      let ok = work.state === 'idle' && stillThisSession()
      if (ok && !force) {
        // Re-check synchronously at the last moment: work that started after the reads above
        // (a new Run, automation, item write or thread link) keeps the chat open.
        if (itemsRev !== undefined && runtime.botItems?.itemWrites?.value !== itemsRev) {
          ok = false
          admissionReason = 'It changed while it was being closed. Try closing it again.'
        } else if (isThreadLinkedChat(runtime, ids)) {
          ok = false
          admissionReason = 'It answers a Slack, GitHub or Linear thread.'
        } else {
          try {
            const now = readOwed()
            if (now.runs > 0 || now.automations) {
              ok = false
              admissionReason =
                'It still has running workers or chat-bound automations. Wait for them, or pass --force to close it anyway.'
            }
          } catch {
            ok = false
            admissionReason = 'Could not check its running workers. Close it once they can be read.'
          }
        }
      }
      admissionRefused = !ok
      return ok
    }
  })
  if (outcome.stopped) {
    // The close already handed the chat's work to its Home Chat; say so only if custody moved.
    try {
      const stillOwed = readOwed()
      if (stillOwed.runs > 0 || stillOwed.automations) {
        return {
          chatId,
          title,
          closed: true,
          handoverFailed: true,
          reason:
            'Closed, but its running workers or chat-bound automations could not be handed over to its Home Chat.'
        }
      }
    } catch {
      return {
        chatId,
        title,
        closed: true,
        handoverFailed: true,
        reason: 'Closed, but Orca could not verify its work was handed over to its Home Chat.'
      }
    }
    return { chatId, title, closed: true }
  }
  return refused(
    chatId,
    title,
    admissionRefused ? (admissionReason ?? busy) : (outcome.reason ?? busy)
  )
}
