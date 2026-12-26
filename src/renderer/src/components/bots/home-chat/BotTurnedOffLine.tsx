// The Home Chat line left when failed looks or tidy-ups turn themselves off, in the UI language.
import { useTranslate } from '@/i18n/use-translate'
import { botCodedText } from '../../../../../shared/bots/core/bot-failure-copy'
import {
  LOOK_AROUND_OFF_NOTE_COPY,
  TIDY_UP_OFF_NOTE_COPY
} from '../../../../../shared/bots/look-around/bot-look-around-off-note'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat/native-chat-types'

export function BotTurnedOffLine({
  block
}: {
  block: Pick<NativeChatTextBlock, 'lookAroundOff' | 'tidyUpOff'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { lookAroundOff, tidyUpOff } = block
  if (lookAroundOff) {
    return (
      <TurnedOffText
        text={t(
          'components.native-chat.lookAround.turnedOff',
          LOOK_AROUND_OFF_NOTE_COPY.turnedOffOther,
          { count: lookAroundOff.count, defaultValue_one: LOOK_AROUND_OFF_NOTE_COPY.turnedOffOne }
        )}
      />
    )
  }
  if (tidyUpOff) {
    return (
      <TurnedOffText
        text={t('components.native-chat.tidyUp.turnedOff', TIDY_UP_OFF_NOTE_COPY.turnedOffOther, {
          count: tidyUpOff.count,
          error: botCodedText(tidyUpOff.error, tidyUpOff.failure, t),
          defaultValue_one: TIDY_UP_OFF_NOTE_COPY.turnedOffOne
        })}
      />
    )
  }
  return null
}

function TurnedOffText({ text }: { text: string }): React.JSX.Element {
  return (
    <p className="min-w-0 max-w-full select-text text-sm text-chat-foreground-faint [overflow-wrap:anywhere]">
      {text}
    </p>
  )
}
