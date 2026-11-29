// The auto-close rule against the runtime: a chat's facts from the same tree its rows read, its items,
// waits, failed turn and unread mail, read for all of a bot's chats at once; closing is admitted in the
// session's lane, and only a close that happened writes why; reopening shows the tab.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Bot } from '../../shared/bot-types'
import type { Automation } from '../../shared/automations/automation-definition'
import { botChatCloseBlocker, type BotChatItemFacts } from '../../shared/bots/bot-chat-auto-close'
import type { BotChatTreeChat } from '../../shared/bots/bot-chat-tree'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { structuredSessionOwnedMailboxes } from '../runtime/orchestration/mailbox/routing/structured-session-mail-target'
import { readSharedBotChatTree, runtimeBotChatTreeIndex } from './bot-chat-tree-host'
import { chatHoldsAgentMail } from './bot-chat-mail-hold'
import { closeBotSession } from './bot-chat-session'
import { writeInChatNow } from './bot-chat-status-line'
import { BotChatAutoClose, type BotChatHostFacts } from './bot-chat-auto-close'
import {
  BotChatAutoCloseMarks,
  botChatAutoCloseMarksFile,
  botChatAutoCloseMarksFileIo
} from './bot-chat-auto-close-marks'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

export const BOT_CHAT_AUTO_CLOSED_LINE =
  'Orca closed this chat because all its items are done or canceled. History is kept. Reopen it from the sidebar.'

/** Long enough after a start for chat records and statuses to load. */
export const BOT_CHAT_AUTO_CLOSE_BOOT_DELAY_MS = 15_000

const NO_ITEMS: BotChatItemFacts = { total: 0, open: 0, lastClosedAt: null, closeSum: 0 }

function botOf(runtime: OrcaRuntimeService, botId: string): Bot | null {
  return runtime.bots.list().find((bot) => bot.id === botId) ?? null
}

/** Unread mail in every mailbox the chat reads: each session of its lineage, its Runs and its Dispatch. */
function unreadMail(runtime: OrcaRuntimeService, chatId: string, liveSessionId: string): number {
  const db = runtime.getOrchestrationDb()
  const mailboxes = new Set<string>()
  for (const id of [chatId, liveSessionId]) {
    if (isOrcaSessionId(id)) {
      mailboxes.add(formatOrcaSessionAddress(id))
    }
  }
  if (isOrcaSessionId(liveSessionId)) {
    structuredSessionOwnedMailboxes(liveSessionId, db).forEach((mailbox) => mailboxes.add(mailbox))
  }
  let count = 0
  for (const mailbox of mailboxes) {
    count += db.getUnreadMessages(mailbox).length
  }
  return count
}

/** The chat's facts: the cheap ones first, and its mail and failed turn only for a chat that could
 *  close (both read as holding it when they can't be read). */
async function chatFacts(
  runtime: OrcaRuntimeService,
  automations: readonly Automation[],
  botId: string,
  chat: BotChatTreeChat,
  items: BotChatItemFacts
): Promise<{ facts: BotChatHostFacts; liveSessionId: string }> {
  const liveSessionId = chat.liveSessionId ?? chat.chatId
  const rootOf = (id: string) => runtime.botItems.chatRootOf(id)
  const waits = automations.filter(
    (automation) =>
      automation.enabled &&
      automation.bot?.botId === botId &&
      automation.bot.chat &&
      rootOf(automation.bot.chat.sessionId) === chat.chatId
  ).length
  const verdict = runtime.readAgentListPublication()?.verdicts[chatPaneKey(liveSessionId)]
  const facts: BotChatHostFacts = {
    chat,
    room: isBotGroupMemberSession(chat.chatId),
    items,
    waits,
    failedTurn: false,
    queuedMail: 0,
    desktopSaysUnread: verdict?.unread === true
  }
  if (botChatCloseBlocker({ ...facts, reply: 'seen' }) === null) {
    facts.failedTurn = await chatHoldsAgentMail(runtime, liveSessionId, true)
    facts.queuedMail = unreadMail(runtime, chat.chatId, liveSessionId)
  }
  return { facts, liveSessionId }
}

/** The bot's chats that drove an item (or just `only`), from one tree read and one items read; null
 *  when the bot is gone. */
async function readBotChatFacts(
  runtime: OrcaRuntimeService,
  automations: () => readonly Automation[],
  botId: string,
  only?: string
): Promise<Map<string, { facts: BotChatHostFacts; liveSessionId: string }> | null> {
  if (!botOf(runtime, botId)) {
    return null
  }
  const [tree, items] = await Promise.all([
    readSharedBotChatTree(runtime, { botId }),
    runtime.botItems.store().chatItemFacts(botId)
  ])
  const listed = automations()
  const read = new Map<string, { facts: BotChatHostFacts; liveSessionId: string }>()
  for (const chat of tree.chats) {
    if (only === undefined ? items[chat.chatId] === undefined : chat.chatId !== only) {
      continue
    }
    read.set(
      chat.chatId,
      await chatFacts(runtime, listed, botId, chat, items[chat.chatId] ?? NO_ITEMS)
    )
  }
  return read
}

export function runtimeBotChatAutoClose(
  runtime: OrcaRuntimeService,
  automations: () => readonly Automation[]
): BotChatAutoClose {
  const marks = new BotChatAutoCloseMarks(
    botChatAutoCloseMarksFileIo(() => botChatAutoCloseMarksFile(getProfileUserDataPath()))
  )
  const readOne = async (botId: string, chatId: string) =>
    (await readBotChatFacts(runtime, automations, botId, chatId))?.get(chatId) ?? null
  const liveOf = async (botId: string, chatId: string): Promise<string> =>
    (await readOne(botId, chatId))?.liveSessionId ?? chatId
  // Handles are ids, so the rule holds no Node timer type.
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let nextTimer = 0
  return new BotChatAutoClose({
    now: () => Date.now(),
    setTimer: (run, ms) => {
      const id = nextTimer++
      const timer = setTimeout(() => {
        timers.delete(id)
        run()
      }, ms)
      timer.unref?.()
      timers.set(id, timer)
      return id
    },
    clearTimer: (handle) => {
      if (typeof handle !== 'number') {
        return
      }
      clearTimeout(timers.get(handle))
      timers.delete(handle)
    },
    facts: async (botId, chatId) =>
      (
        await readOne(botId, chatId).catch((error: unknown) => {
          console.warn('[bots] could not read a chat for auto-close', error)
          return null
        })
      )?.facts ?? null,
    botFacts: async (botId) => {
      const read = await readBotChatFacts(runtime, automations, botId)
      return read ? new Map([...read].map(([chatId, { facts }]) => [chatId, facts] as const)) : null
    },
    botIds: () => runtime.bots.list().map((bot) => bot.id),
    close: async (botId, chatId, by, admit) => {
      const sessionId = await liveOf(botId, chatId)
      // Only an idle chat closes, and only while nothing came in since the countdown's last read.
      const outcome = await closeBotSession(
        runtime,
        sessionId,
        (work) => work.state === 'idle' && admit()
      )
      if (outcome.stopped && by === 'orca') {
        const written = await writeInChatNow(
          sessionId,
          { kind: 'status', text: BOT_CHAT_AUTO_CLOSED_LINE },
          'auto-close'
        )
        if (!written) {
          console.warn('[bots] could not write the auto-close line', { sessionId })
        }
      }
      return outcome.stopped
    },
    reopen: async (botId, chatId) => {
      const bot = botOf(runtime, botId)
      if (!bot) {
        return
      }
      await runtime.publishStructuredAgentSessionTab({
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        sessionId: await liveOf(botId, chatId),
        agent: bot.agent,
        activate: false
      })
    },
    marks,
    changed: (botId) => runtime.notifyBotsChanged({ botIds: [botId], kinds: ['chats'] })
  })
}

let uninstallPrevious: (() => void) | null = null

/** The runtime's chat tree index and auto-close; once chats and statuses have loaded, every quiet
 *  chat starts its countdown from the full time. A reply read in the desktop's Agents list reads the
 *  bot's chats again. */
export function installBotChatRuntime(
  runtime: OrcaRuntimeService,
  automations: () => readonly Automation[]
): void {
  uninstallPrevious?.()
  runtime.botChatTreeIndex = runtimeBotChatTreeIndex(runtime)
  const autoClose = runtimeBotChatAutoClose(runtime, automations)
  runtime.botChatAutoClose = autoClose
  // Marks load now, so startup's mail redrive can name a chat Orca closed.
  void autoClose.ready()
  const boot = setTimeout(() => void autoClose.boot(), BOT_CHAT_AUTO_CLOSE_BOOT_DELAY_MS)
  boot.unref?.()
  const stopVerdicts = runtime.onAgentListChanged((paneKeys) => {
    const index = runtime.botChatTreeIndex
    const botIds = paneKeys
      ? [...paneKeys].flatMap((paneKey) => index?.botOfPane(paneKey) ?? [])
      : undefined
    if (!botIds || botIds.length > 0) {
      autoClose.changesNoticed({ ...(botIds ? { botIds } : {}), kinds: ['status'] })
    }
  })
  uninstallPrevious = () => {
    clearTimeout(boot)
    stopVerdicts()
    autoClose.dispose()
  }
}
