import { BOT_IS_UNAVAILABLE } from '#shared/bots/move/bot-move'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ChatPress, ChatPressed } from '#shared/plugins/workers/plugin-chat-protocol'
import { localSenderRole, refusedText } from '../../local-connectors/sender-role'
import type { ChatAppInboxAccount, ChatAppInboxDeps } from './chat-app-inbox'
import { UNSURE } from './chat-app-questions'
import { keep } from './chat-app-state-store'
import { isStop, NOT_STOPPED } from './chat-app-working-posts'

/** Some chat apps change a post only within 5 seconds of a press. */
const ANSWER_MS = 2_000
const MOST_REMEMBERED = 200

/** What becomes of a press of a button in a plugin's chat app, and what the app shows for it. */
export class ChatAppPresses {
  /** So that a press that comes again gets the same answer and counts once. */
  private readonly answers = new Map<string, { press: string; answer: Promise<ChatPressed> }>()

  constructor(
    private readonly deps: Pick<
      ChatAppInboxDeps,
      'bot' | 'turnsAway' | 'seam' | 'host' | 'outbox' | 'questions' | 'state' | 'working'
    >
  ) {}

  /** Never rejects. */
  async pressed(account: ChatAppInboxAccount, press: ChatPress): Promise<ChatPressed> {
    const { at, button, sender } = press
    const isClosed = () => this.deps.state.isClosed(account.id, at.chat)
    if (isClosed()) {
      return {}
    }
    const key = [account.id, at.chat, press.id].join('\0')
    const same = JSON.stringify([account.binding, at.message, at.thread, button, sender.id])
    const known = this.answers.get(key)
    if (known && known.press !== same) {
      return { note: UNSURE }
    }
    const live = this.deps.outbox.connectionOf(account.id)
    const answer: Promise<ChatPressed> =
      known?.answer ??
      this.answer(account, press).catch((error: unknown) => {
        console.warn('[chat-apps] could not answer a press', error)
        return isStop(press) ? NOT_STOPPED : { note: UNSURE }
      })
    keep(this.answers, key, { press: same, answer }, MOST_REMEMBERED)
    const soon = await withTimeout<ChatPressed | null>(answer, ANSWER_MS, null)
    if (!soon && !known) {
      void answer.then(({ post }) => {
        const isOpen = live && this.deps.outbox.connectionOf(account.id) === live
        return post && isOpen && live.can.includes('edit') ? live.edit(at, post) : undefined
      })
    }
    if (isClosed()) {
      // Somebody joined meanwhile: what it changes in the post is not for them.
      return {}
    }
    return soon ?? { note: 'This takes longer. Orca has not confirmed it yet.' }
  }

  forget(account: string): void {
    for (const key of this.answers.keys()) {
      if (key.startsWith(`${account}\0`)) {
        this.answers.delete(key)
      }
    }
  }

  private async answer(account: ChatAppInboxAccount, press: ChatPress): Promise<ChatPressed> {
    const { sender } = press
    const { state, bot: botOf, outbox, questions, working } = this.deps
    const seam = this.deps.seam()
    if (!botOf(account.botId) || !seam) {
      return isStop(press) ? NOT_STOPPED : { note: UNSURE }
    }
    if (this.deps.turnsAway?.(account.botId)) {
      return { note: BOT_IS_UNAVAILABLE }
    }
    const live = outbox.connectionOf(account.id)
    const roleOnList = () => {
      const bot = botOf(account.botId)
      return bot && !sender.bot && !state.isClosed(account.id, press.at.chat)
        ? localSenderRole(bot, 'plugin', account.id, account.owner, sender.id)
        : null
    }
    const roleNow = () => (outbox.connectionOf(account.id) === live ? roleOnList() : null)
    if (!roleNow()) {
      return { note: refusedText(isStop(press) ? 'stop this' : 'answer') }
    }
    return isStop(press)
      ? working.stop(seam, this.deps.host(), account.id, press)
      : questions.pressed(seam, account, press, roleNow, () => roleOnList() !== null)
  }
}
