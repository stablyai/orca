// An open question's answers: one row per quick reply, then an Other… field (the rows in
// BotItemQuickReplyRowsInner). With the item's bot, Other… reads `@` as the comment box does:
// typing `@` opens its bot list in the bot's room and a pick writes the same structured token
// (`[Bot: <name>](bot:<id>)`) into the draft, so the answer goes as the words typed.
import { useState } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import { BotItemCommentRoom } from './bot-item-comment-pickers'
import { BotItemOtherMentions } from './bot-item-other-mentions'
import {
  BotItemQuickReplyRowsInner,
  type BotItemQuickReplyRowsInnerProps
} from './BotItemQuickReplyRowsInner'

export { BOT_ITEM_OPEN_QUESTION_TEXT } from './BotItemQuickReplyRowsInner'

export type BotItemQuickReplyRowsProps = Omit<
  BotItemQuickReplyRowsInnerProps,
  'other' | 'setOther' | 'clearOtherOnSubmit' | 'fieldRef' | 'otherMentions'
> & {
  /** The Other… field's words, when the caller keeps them across its own changes. */
  other?: string
  onOtherChange?: (words: string) => void
  /** The item's bot: Other… reads `@` in its room, as the comment box does. Absent, a plain field. */
  bot?: Bot
  /** The Other… picker's scope, one per question line when the parent knows it. */
  mentionScopeKey?: string
}

export function BotItemQuickReplyRows(props: BotItemQuickReplyRowsProps): React.JSX.Element {
  const [ownOther, setOwnOther] = useState('')
  const { bot, other: heldOther, onOtherChange, mentionScopeKey, ...rest } = props
  const inner: BotItemQuickReplyRowsInnerProps = {
    ...rest,
    other: heldOther ?? ownOther,
    setOther: onOtherChange ?? setOwnOther,
    // A field its owner keeps is cleared by that owner once the answer is taken.
    clearOtherOnSubmit: onOtherChange === undefined
  }
  if (!bot) {
    return <BotItemQuickReplyRowsInner {...inner} />
  }
  const scopeKey = mentionScopeKey ?? `bot-item-other:${bot.id}:${props.question}`
  return (
    <BotItemCommentRoom bot={bot}>
      <BotItemOtherMentions
        bot={bot}
        scopeKey={scopeKey}
        other={inner.other}
        setOther={inner.setOther}
      >
        {(otherMentions, fieldRef) => (
          <BotItemQuickReplyRowsInner
            {...inner}
            fieldRef={fieldRef}
            otherMentions={otherMentions}
          />
        )}
      </BotItemOtherMentions>
    </BotItemCommentRoom>
  )
}
