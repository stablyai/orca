// An ask's answers held on this device, in chat's draft store so a reload keeps them: picked or typed
// on its card, until the host has the comment that sent them. What a held answer is, and how it is
// stored, is the shared model's (src/shared/bots/bot-item-held-answers).
import { useCallback, useMemo } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import type { Translate } from '@/i18n/use-translate'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { BotItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { BOT_ITEM_LIMITS } from '../../../../../shared/bots/bot-items'
import {
  botItemHeldAnswersAfterDelivery,
  botItemHeldAnswer,
  botItemHeldAnswersComment,
  botItemHeldAnswersOverLimit,
  botItemHeldAnswerWas,
  readBotItemHeldAnswers,
  writeBotItemHeldAnswers,
  type BotItemHeldAnswer,
  type BotItemHeldComment,
  type BotItemHeldAnswers,
  type BotItemHeldAnswersLimit
} from '../../../../../shared/bots/bot-item-held-answers'
import {
  botItemPendingCommentText,
  type BotItemPendingComment,
  type BotItemPendingIntent
} from '../../../../../shared/bots/bot-item-pending-comments'
import { useNativeChatDraft } from '../../native-chat/drafts/use-native-chat-draft'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'
import { returnMessageToComposer } from '../../native-chat/session/structured/delivery/structured-agent-session-message-hand-back'

const NOT_COMPOSING = (): boolean => false

type BotItemCommentTextLimit = { kind: 'text'; length: number; max: number }

export type BotItemCommentLimit =
  | BotItemHeldAnswersLimit
  | BotItemCommentTextLimit
  | { kind: 'answer-in-flight' }
  | { kind: 'separate-comment-unsupported' }
export type BotItemAnswerOverride = { index: number; words: string | null }
export type BotItemDesktopHeldComment = BotItemHeldComment &
  Pick<BotItemPendingIntent, 'rideAlongSkills'>

export function botItemCommentTextLimit(text: string): BotItemCommentTextLimit | null {
  const max = BOT_ITEM_LIMITS.text
  return text.length > max ? { kind: 'text', length: text.length, max } : null
}

export function prepareBotItemHeldAnswers(
  shape: BotItemQuestionShape,
  picks: BotItemHeldAnswers,
  override?: BotItemAnswerOverride
) {
  const posting = [...picks]
  if (override) {
    posting[override.index] = override.words ? botItemHeldAnswer(override.words) : null
  }
  const comment = botItemHeldAnswersComment(shape, posting)
  return { posting, comment, limit: botItemCommentTextLimit(comment.text) }
}

/** The box can add to a held batch or send its own words with the batch. */
export function prepareBotItemBoxReply(
  shape: BotItemQuestionShape,
  picks: BotItemHeldAnswers,
  answer: BotItemHeldAnswer,
  line: number | null,
  text: string
) {
  const limit = botItemHeldAnswersOverLimit(
    line === null ? [...picks, answer] : picks.map((pick, at) => (at === line ? answer : pick))
  )
  if (limit || line !== null) {
    return { limit, rideAlong: null }
  }
  const rideAlong = picks.some(Boolean)
    ? { ...botItemHeldAnswersComment(shape, picks, answer), rideAlongSkills: answer.skills }
    : null
  return { limit: botItemCommentTextLimit(rideAlong?.text ?? text), rideAlong }
}

/** Words and attachments that are not already kept on the question card. */
export function botItemRejectedReplyDraft(
  entry: BotItemPendingComment,
  held: string
): BotItemHeldAnswer | null | undefined {
  const { intent, paths, skills = [] } = entry
  if (!intent || intent.shape.decisions.length < 2) {
    return botItemHeldAnswer(botItemPendingCommentText(entry), paths, skills)
  }
  const stored = readBotItemHeldAnswers(intent.shape, held)
  const picks = intent.answers.map((words, index) => (words ? (stored[index] ?? null) : null))
  if (
    intent.answers.some(
      (words, index) => words && !botItemHeldAnswerWas(picks[index] ?? null, words)
    )
  ) {
    return undefined
  }
  const picked = botItemHeldAnswersComment(intent.shape, picks)
  if (picked.paths.some((path, index) => paths[index] !== path)) {
    return undefined
  }
  if (intent.rideAlongText !== undefined) {
    return intent.rideAlongSkills
      ? botItemHeldAnswer(
          intent.rideAlongText,
          paths.slice(picked.paths.length),
          intent.rideAlongSkills
        )
      : undefined
  }
  return picked.paths.length === paths.length &&
    skills.every(({ path }) => picked.skills.some((skill) => skill.path === path))
    ? null
    : undefined
}

export function botItemHeldAnswersScope(bot: BotRef, itemUid: string, askId: string): string {
  return `bot-item-answers:${botRefKey(bot)}:${itemUid}:${askId}`
}

/** An ask's answers held on this device, per question line. */
export function useBotItemHeldAnswers(
  scopeKey: string,
  shape: BotItemQuestionShape
): { held: (BotItemHeldAnswer | null)[]; hold: (answers: BotItemHeldAnswers) => void } {
  const { draft, setDraft } = useNativeChatDraft(scopeKey, NOT_COMPOSING)
  const held = useMemo(() => readBotItemHeldAnswers(shape, draft), [shape, draft])
  const hold = useCallback(
    (answers: BotItemHeldAnswers) => setDraft(writeBotItemHeldAnswers(shape, answers)),
    [setDraft, shape]
  )
  return { held, hold }
}

/** The host has a send (or may: one discarded after it may have arrived): each answer it sent leaves
 *  the ask's held answers, where that question still holds what was sent. */
export function botItemClearDeliveredAnswers(scopeKey: string, intent: BotItemPendingIntent): void {
  writeNativeChatDraftCache(
    scopeKey,
    botItemHeldAnswersAfterDelivery(readNativeChatDraftCache(scopeKey), intent)
  )
}

/** A held answer back in a comment box's draft (`boxScope`), after its words, as chat hands back a
 *  message it didn't send: its [Image #N] become chips of its images again, its skills pills. True
 *  once the draft is saved: only then may the held copy go, or a reload could lose the answer. */
export function returnBotItemHeldAnswer(
  boxScope: string,
  { words, images, skills }: BotItemHeldAnswer,
  recoveredBotItemReplyTo?: string
): boolean {
  return returnMessageToComposer(
    boxScope,
    `held-${createNonSecureContextUuid()}`,
    [
      { type: 'text', text: words },
      ...images.map((path) => ({ type: 'image-ref' as const, path }))
    ],
    undefined,
    undefined,
    [...skills],
    recoveredBotItemReplyTo
  )
}

/** Why the box kept an answer: the held answers with it would pass one comment's limit. */
export function botItemHeldAnswersLimitNotice(t: Translate, limit: BotItemCommentLimit): string {
  if (limit.kind === 'answer-in-flight') {
    return t(
      'bots.items.ask.answerInFlight',
      'An answer to this question is being sent. Your draft is still in the comment box.'
    )
  }
  if (limit.kind === 'separate-comment-unsupported') {
    return t(
      'bots.items.ask.separateCommentUnsupported',
      'Update Orca on the bot’s computer to send this as a separate comment.'
    )
  }
  const { kind, max } = limit
  if (kind === 'text') {
    return t(
      'bots.items.ask.heldTextLimit',
      'This comment has {{length}} characters. The limit is {{max}}. Shorten the text or attach the details as a file.',
      { length: limit.length, max }
    )
  }
  return kind === 'images'
    ? t(
        'bots.items.ask.heldImagesLimit',
        'Your answers go as one comment, which takes up to {{max}} images. Send the answers held so far first, or remove some.',
        { max }
      )
    : t(
        'bots.items.ask.heldSkillsLimit',
        'Your answers go as one comment, which takes up to {{max}} skills. Send the answers held so far first, or remove some.',
        { max }
      )
}

export function botItemEditOccupiedNotice(t: Translate): string {
  return t(
    'bots.items.ask.finishDraftToEdit',
    'Finish or clear the comment box before editing this reply.'
  )
}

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
  /** Editing a line in the comment box takes it over: its pick goes, and the box answers it. */
  bind: (index: number) => void
  /** The picked line shown open to change: the box answers it, its pick kept until a new answer. */
  reopened: number | null
  /** Reopen a picked line; its pick again, or the box's Enter, folds it back. */
  reopen: (index: number) => void
  /** Send: the picks post as one comment, optionally applying the shown line's uncommitted answer
   *  (or clearing it when `words` is null) in the same write. `empty`: none picked; `none`: no line is open. */
  send: (override?: BotItemAnswerOverride) => 'sent' | 'held' | 'empty' | 'none'
  /** The text limit for the comment Send would post. */
  textLimit?: (override?: BotItemAnswerOverride) => BotItemCommentLimit | null
  boxBusy?: boolean
  editing?: boolean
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
