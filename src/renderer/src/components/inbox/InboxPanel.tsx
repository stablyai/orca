import { useTranslate } from '@/i18n/use-translate'
import { InboxPage } from './InboxPage'
import { InboxQuestionCard } from './InboxQuestionCard'
import { inboxOwnerActions } from './inbox-owner-actions'
import { useInboxFeed } from './use-inbox-feed'

/** The right sidebar's Inbox panel: what agent sessions on this computer ask their owner. */
export default function InboxPanel(): React.JSX.Element | null {
  const t = useTranslate()
  const feed = useInboxFeed()
  const actions = inboxOwnerActions()
  if (!feed.loaded) {
    return null
  }
  return (
    <InboxPage
      items={feed.items}
      at={(item) => item.sortAt}
      render={(item) => {
        const { key, entry, label } = item
        return (
          <InboxQuestionCard
            key={key}
            entry={entry}
            session={label}
            onAnswer={(text) => actions.answer(item, text)}
            onDismiss={() => actions.dismiss(item)}
          />
        )
      }}
      empty={t('inbox.allEmpty', 'Nothing is waiting for you across your workspaces.')}
    />
  )
}
