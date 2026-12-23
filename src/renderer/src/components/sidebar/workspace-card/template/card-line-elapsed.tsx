import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { formatNativeChatDuration } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { cardElement } from './card-template-compiler'

function CardLineElapsed({ startedAt }: { startedAt: number }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(1_000, true)
  return (
    <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
      {formatNativeChatDuration(Math.max(0, (now - startedAt) / 1000), t)}
    </span>
  )
}

export const CARD_LINE_ELAPSED_PARTS = {
  LineElapsed: cardElement(['startedAt'], (props) =>
    typeof props.startedAt === 'number' ? <CardLineElapsed startedAt={props.startedAt} /> : null
  )
}
