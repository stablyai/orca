import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ChatPress, ChatPressed } from '#shared/plugins/workers/plugin-chat-protocol'
import { localSenderRole, refusedText } from '../../local-connectors/sender-role'
import type { ChatAppInboxAccount, ChatAppInboxDeps } from './chat-app-inbox'
import { UNSURE } from './chat-app-questions'
import { keep } from './chat-app-state-store'
import { isStop, NOT_STOPPED, STOPPING } from './chat-app-working-posts'

/** Some chat apps change a post only within 5 seconds of a press. */
const ANSWER_MS = 2_000
const MOST_REMEMBERED = 200

/** What becomes of a press of a button in a plugin's chat app, and what the app shows for it. */
export class ChatAppPresses {
  /** So that a press that comes again gets the same answer and counts once. */
  private readonly answers = new Map<string, Promise<ChatPressed>>()

  constructor(
    private readonly deps: Pick<
      ChatAppInboxDeps,
      'bot' | 'seam' | 'host' | 'outbox' | 'questions' | 'working'
    >
  ) {}

  /** Never rejects. */
  pressed(account: ChatAppInboxAccount, press: ChatPress): Promise<ChatPressed> {
    const key = [account.id, press.at.chat, press.id].join('\0')
    const failed = isStop(press) ? NOT_STOPPED : { note: UNSURE }
    const answer =
      this.answers.get(key) ??
      this.answer(account, press).catch((error: unknown) => {
        console.warn('[chat-apps] could not answer a press', error)
        return failed
      })
    keep(this.answers, key, answer, MOST_REMEMBERED)
    return this.inTime(account, press, answer)
  }

  private async inTime(
    account: ChatAppInboxAccount,
    press: ChatPress,
    answer: Promise<ChatPressed>
  ): Promise<ChatPressed> {
    const soon = await withTimeout<ChatPressed | null>(answer, ANSWER_MS, null)
    if (!soon) {
      void answer.then(({ post }) => {
        const live = this.deps.outbox.connectionOf(account.id)
        return post && live?.can.includes('edit') ? live.edit(press.at, post) : undefined
      })
    }
    return soon ?? (isStop(press) ? STOPPING : {})
  }

  private async answer(account: ChatAppInboxAccount, press: ChatPress): Promise<ChatPressed> {
    const { sender } = press
    const bot = this.deps.bot(account.botId)
    const seam = this.deps.seam()
    if (!bot || !seam) {
      return isStop(press) ? NOT_STOPPED : { note: UNSURE }
    }
    const role = localSenderRole(bot, 'plugin', account.id, account.owner, sender.id)
    if (!role || sender.bot) {
      return { note: refusedText(isStop(press) ? 'stop this' : 'answer') }
    }
    if (isStop(press)) {
      return this.deps.working.stop(seam, this.deps.host(), account.id, press)
    }
    return this.deps.questions.pressed(seam, account, press, role)
  }
}
