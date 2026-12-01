// What the steps hook gives the ask card and the item view: the waiting ask's lines, and what the
// card's quick replies and Type your answer… do.
import type {
  BotItemHeldAnswer,
  BotItemHeldAnswersLimit
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import type { BotItemLineChecks } from './bot-item-line-checks'

export type BotItemSendOverride = { index: number; words: string | BotItemHeldAnswer | null }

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
  pick: (
    index: number,
    words: string | BotItemHeldAnswer,
    holdOnly?: boolean
  ) => BotItemHeldAnswersLimit | null
  /** Editing a line in the comment box takes it over: its pick goes, and the box answers it. */
  bind: (index: number) => void
  /** The picked line shown open to change: the box answers it, its pick kept until a new answer. */
  reopened: number | null
  /** Reopen a picked line; its pick again, or the box's Enter, folds it back. */
  reopen: (index: number) => void
  /** Send: the picks post as one comment, optionally applying the shown line's uncommitted answer
   *  (or clearing it when `words` is null) in the same write. `empty`: none picked; `none`: no line is open;
   *  a limit: the comment would pass it, and nothing changed. */
  send: (override?: BotItemSendOverride) => 'sent' | 'empty' | 'none' | BotItemHeldAnswersLimit
  /** No line open, and a send of them on its way (not failed): Send reads as sending until the read. */
  sending: boolean
  /** The comment box has no words or images: a held answer can go back in without mixing. */
  boxEmpty: boolean
  /** The line index the box's unsent draft answers (null when empty or answering no line). */
  draftingLine: number | null
  /** The box holds a comment of its own (its "Replying to" closed with ×), or words that answered an
   *  older question (a refused reply put back, or a draft whose line went): Type your answer… only
   *  focuses it, never naming a line for them. */
  boxPlain: boolean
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
  /** Focus the box as it is: its words, attachments and the line it answers stay. */
  focus: () => void
  /** Pick-several lines' checked rows, by line id; the box's Enter answers with them first. */
  checks?: BotItemLineChecks
  /** The waiting ask of several questions, all its lines at once. */
  steps?: BotItemQuestionSteps | null
  /** Per ask, the answers of its sends on their way, by line. */
  sent?: ReadonlyMap<string, readonly (string | null)[]>
}
