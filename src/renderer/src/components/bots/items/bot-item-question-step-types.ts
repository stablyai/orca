import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemCommentSkill } from '../../../../../shared/bots/bot-items'
import type {
  BotItemHeldAnswer,
  BotItemHeldAnswersLimit
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemWaitingLine } from '../../../../../shared/bots/bot-item-question-answers'
import type { BotItemReplyMarkState } from '../../../../../shared/bots/bot-item-reply-target'

export type BotItemQuestionSteps = {
  askId: string
  shape: BotItemQuestionShape
  /** Per line, the answer picked here and not sent yet; only on lines still open to a pick. */
  picks: readonly (BotItemHeldAnswer | null)[]
  /** The lines still open to a pick: no comment answered them, and no send of them is on its way. */
  lines: readonly number[]
  /** A quick reply: picks it, or swaps it for the line's other pick; picked again, it stays.
   *  `holdOnly`: held without posting, though it fills the last open line (another line is about to
   *  reopen). */
  pick: (index: number, words: string, holdOnly?: boolean) => void
  /** Several lines' answers held at once, as Send posts the checks waiting on each: every line's
   *  answer goes in one write, so the comment they fill never posts half of them. `posted` once they
   *  fill every open line or the footer requests a partial send; `held` while one waits for its own answer. */
  pickMany: (
    answers: readonly (BotItemHeldAnswer | null)[],
    sendPartial?: boolean
  ) => 'posted' | 'held' | 'none'
  /** Editing a line in the comment box takes it over: its pick goes, and the box answers it. */
  bind: (index: number) => void
  /** The picked line shown open to change: the box answers it, its pick kept until a new answer. */
  reopened: number | null
  /** Reopen a picked line; its pick again, or the box's Enter, folds it back. */
  reopen: (index: number) => void
  /** Send: the picks post as one comment. `empty`: none picked; `none`: no line is open. */
  send: () => 'sent' | 'empty' | 'none'
  /** No line open, and a send of them on its way (not failed): Send reads as sending until the read. */
  sending: boolean
}

export type BotItemQuickReplyActions = {
  send: (text: string) => void
  edit: (text: string) => void
  /** A held answer back into the box, its files and skills too, to change and hold again; `plain`:
   *  answers held for an earlier ask, as a comment of its own answering no line. True once the box's
   *  draft is saved, when the held copy may go. */
  restore: (answer: BotItemHeldAnswer, plain?: boolean) => boolean
  /** Answer in the comment box: it takes focus, glowing once, with `words` after its own. */
  type: (words?: string) => void
  /** The waiting ask of several questions, all its lines at once. */
  steps?: BotItemQuestionSteps | null
  /** Per ask, the answers of its sends on their way, by line. */
  sent?: ReadonlyMap<string, readonly (string | null)[]>
}

export type BotItemQuestionStepsState = {
  steps: BotItemQuestionSteps | null
  sent: ReadonlyMap<string, readonly (string | null)[]>
  /** A quick reply of one question, posted at once as it always has. */
  quick: (text: string) => void
  /** The comment box's send: it answers only the question its "Replying to" names; with none named
   *  (its × closed), the comment answers nothing. A limit the held answers would pass together
   *  refuses it, and the box keeps it. */
  fromBox: (
    text: string,
    paths: readonly string[],
    replyingTo: string | null,
    skills?: readonly BotItemCommentSkill[]
  ) => BotItemHeldAnswersLimit | null
  /** The box's next draft answers no line: recovered answers of an earlier ask, a comment of its own. */
  answerNone: () => void
  /** Type your answer, or a quick reply's edit, on a one-question ask: the box answers it, its words too. */
  answerWaiting: () => void
  /** What the comment box replies to: the line named when its draft started (shared with the phone). */
  waitingLine: BotItemWaitingLine | null
  /** Its "Replying to" closed (×) on that line, kept with the draft (shared with the phone). */
  replyMark: BotItemReplyMarkState
}
