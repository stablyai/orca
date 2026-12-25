import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { InboxPage } from './InboxPage'
import { InboxQuestionCard } from './InboxQuestionCard'
import { retryInboxEntries } from './inbox-entry-store'
import { inboxOwnerActions } from './inbox-owner-actions'
import { useInboxFeed } from './use-inbox-feed'

/** The right sidebar's Inbox panel: what agent sessions on this computer ask their owner. */
export default function InboxPanel(): React.JSX.Element | null {
  const t = useTranslate()
  const feed = useInboxFeed()
  const actions = inboxOwnerActions()
  if (!feed.loaded && !feed.failed) {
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
      empty={
        feed.failed ? (
          <span className="flex flex-col items-center gap-2">
            {t('inbox.readFailed', "Couldn't read your Inbox.")}
            <Button size="xs" variant="outline" onClick={retryInboxEntries}>
              {t('inbox.retry', 'Try again')}
            </Button>
          </span>
        ) : (
          t('inbox.allEmpty', 'Nothing is waiting for you across your workspaces.')
        )
      }
    />
  )
}
