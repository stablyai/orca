import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import type {
  BotItemHeldAnswer,
  BotItemHeldAnswersLimit
} from '../../../../../shared/bots/bot-item-held-answers'

export type StepsOverride = { index: number; words: string | null }

export type BotItemQuestionSteps = {
  askId: string
  shape: BotItemQuestionShape
  /** Per line, the answer picked here and not sent yet; only on lines still open to a pick. */
  picks: readonly (BotItemHeldAnswer | null)[]
  /** The lines still open to a pick: no comment answered them, and no send of them is on its way. */
  lines: readonly number[]
  /** A quick reply: picks it, or swaps it for the line's other pick; picked again, it stays.
   *  `holdOnly`: held without posting, though it fills the last open line (another line is about to
   *  reopen). The limit of one comment it would take the answers past refuses it. */
  pick: (index: number, words: string, holdOnly?: boolean) => BotItemHeldAnswersLimit | null
  /** Editing a line in the comment box takes it over: its pick goes, and the box answers it. */
  bind: (index: number) => void
  /** The picked line shown open to change: the box answers it, its pick kept until a new answer. */
  reopened: number | null
  /** Reopen a picked line; its pick again, or the box's Enter, folds it back. */
  reopen: (index: number) => void
  /** Open lines skipped here: no answer, and Send closes them unanswered. */
  skipped: readonly number[]
  /** Skip a line, or take the skip back; a pick or the box's answer takes it back too. Absent when
   *  the host can't take skipped lines. */
  skip?: (index: number, on: boolean) => void
  /** Send: the picks post as one comment, optionally applying the shown line's uncommitted answer
   *  (or clearing it when `words` is null) in the same write. `empty`: none picked; `none`: no line is open;
   *  a limit: the comment would pass it, and nothing changed. */
  send: (override?: StepsOverride) => 'sent' | 'empty' | 'none' | BotItemHeldAnswersLimit
  /** Sending to the host is unavailable (host offline or reconnecting); local picks stay enabled. */
  sendDisabled?: boolean
  /** No line open, and a send of them on its way (not failed): Send reads as sending until the read. */
  sending: boolean
}

export type BotItemQuickReplyActions = {
  send: (text: string) => BotItemHeldAnswersLimit | null | void
  /** Takes typed Other… words in place of `send`; false leaves them in their field, the answer not yet taken. */
  sendOther?: (words: string) => boolean
  /** Told on each edit of an Other… field; `starting`: the field was empty before it. */
  otherEdited?: (starting: boolean) => void
  /** Sending to the host is unavailable (host offline or reconnecting). */
  sendDisabled?: boolean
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
  /** Where an ask's drafts live on this device: the scope the steps and delivery use too. */
  otherDraftsScope: (askId: string) => string
}
