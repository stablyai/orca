// The person's mark beside their own message, across from the bot's face.
import type { ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { PersonTypist } from '#shared/agent-session/journal/agent-journal-typed-by'
import { useOtherPersonTypist } from '../NativeChatTypedByTag'

const OWNER_EMOJI = '🙂'

export function NativeChatOwnerMark({
  typist,
  children
}: {
  typist: PersonTypist | undefined
  children: ReactNode
}): ReactNode {
  const t = useTranslate()
  if (useOtherPersonTypist(typist) !== undefined) {
    return children
  }
  return (
    <div data-native-chat-owner-message="" className="flex items-start gap-(--chat-face-gap)">
      <div className="min-w-0 flex-1">{children}</div>
      <span
        data-native-chat-owner-face=""
        role="img"
        aria-label={t('components.native-chat.ownerMark', 'You')}
        className="flex size-(--chat-face) shrink-0 select-none items-center justify-center rounded-md border border-chat-user-border bg-chat-user-surface text-sm"
      >
        {OWNER_EMOJI}
      </span>
    </div>
  )
}
