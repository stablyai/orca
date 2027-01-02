import { createContext, useContext } from 'react'
import { PersonAvatar } from '@/components/PersonAvatar'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '#shared/bot-types'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import {
  otherPersonTypistWords,
  typistOtherThanViewer,
  type PersonTypist
} from '#shared/agent-session/journal/agent-journal-typed-by'

/** The typist when it is someone other than this window's Orca account, else undefined. */
export function useOtherPersonTypist(typist: PersonTypist | undefined): PersonTypist | undefined {
  const viewer = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.cloud?.userId
  )
  return typistOtherThanViewer(typist, viewer)
}

/** Who had the chat's bot before, on the same computer. */
export const ChatPastOwnersContext = createContext<Bot['pastOwners']>(undefined)

/** As above, for a message in the transcript. One typed at the computer itself names nobody, so until the bot
 *  got a new owner it was the old one's. */
export function useMessageTypist(message: NativeChatMessage): PersonTypist | undefined {
  const t = useTranslate()
  const { typist, timestamp } = message
  const isNamed = typist ?? message.from ?? message.asker ?? message.orcaNotice
  const unnamed = !isNamed && !message.automationRun && !message.restartContinuation
  const past = useContext(ChatPastOwnersContext)?.find(
    ({ until }) => unnamed && timestamp !== null && timestamp <= until
  )
  return useOtherPersonTypist(
    past
      ? {
          ...past,
          own: false,
          computer: t('bots.settingsView.thisComputerDetail', 'This computer')
        }
      : typist
  )
}

/** "Sam Lee · Sam's MacBook Pro" over a message another person typed on their paired computer. */
export function NativeChatTypedByTag({ typist }: { typist: PersonTypist }): React.JSX.Element {
  const t = useTranslate()
  const { name, computer, label } = otherPersonTypistWords(typist, t)
  if (isBotChatSharingReleased()) {
    return (
      <span title={label} className="flex min-w-0 max-w-full items-center gap-1.5 pb-0.5 text-xs">
        <PersonAvatar name={name} className="size-5" />
        <span className="min-w-0 truncate font-medium text-chat-foreground">{name}</span>
      </span>
    )
  }
  return (
    <Badge variant="chatSender" title={label}>
      <span className="min-w-0 truncate font-medium text-chat-foreground">{name}</span>
      <span aria-hidden>·</span>
      <span className="min-w-0 truncate">{computer}</span>
    </Badge>
  )
}

/** The queued card's "From Sam Lee · Sam's MacBook Pro", worded like an agent's "From". */
export function NativeChatTypedByQueuedLine({
  typist
}: {
  typist: PersonTypist
}): React.JSX.Element {
  const t = useTranslate()
  const { name, computer, label } = otherPersonTypistWords(typist, t)
  return (
    <div
      className="flex min-w-0 max-w-full items-center text-xs text-chat-foreground-faint"
      title={label}
    >
      <span className="shrink-0">
        {t('components.native-chat.queuedMessages.fromSender', 'From')}
      </span>
      <span className="min-w-0 truncate pr-1 pl-2">{name}</span>
      <span aria-hidden className="shrink-0 pr-1">
        ·
      </span>
      <span className="min-w-0 truncate">{computer}</span>
    </div>
  )
}
