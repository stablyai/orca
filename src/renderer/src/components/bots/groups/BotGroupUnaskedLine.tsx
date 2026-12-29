import { useTranslate } from '@/i18n/use-translate'

/** Posts whose stored turns and remote asks are both empty. A timeline row can drop turns that a
 *  posted reply drew separately, so this reads the stored page, not that copy. */
export function unaskedOwnerPostIds(
  messages: readonly {
    id: string
    author: { kind: 'owner' | 'bot' }
    turns: readonly unknown[]
    remoteAsks?: readonly unknown[]
  }[]
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (
      message.author.kind === 'owner' &&
      message.turns.length === 0 &&
      !message.remoteAsks?.length
    ) {
      ids.add(message.id)
    }
  }
  return ids
}

/** Under an owner post that named nobody and woke nobody, including by the room's reply mode. */
export function BotGroupUnaskedLine(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      data-group-unasked
      className="min-w-0 max-w-full select-text text-sm text-chat-foreground-faint [overflow-wrap:anywhere]"
    >
      {t('bots.groups.noBotAsked', 'No bot was asked. Mention one with @Name or change Replies.')}
    </p>
  )
}
