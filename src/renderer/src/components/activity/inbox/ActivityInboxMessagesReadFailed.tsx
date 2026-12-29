import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { OwnerMessageHost } from '@/lib/owner-messages/owner-message-hosts'
import { retryOwnerMessages } from '@/lib/owner-messages/owner-messages'

export function ActivityInboxReadFailed({
  text,
  onRetry
}: {
  text: string
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div role="alert" className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1">{text}</span>
      <Button variant="outline" size="xs" onClick={onRetry}>
        {t('activityInbox.retryRead', 'Retry')}
      </Button>
    </div>
  )
}

export function ActivityInboxMessagesReadFailed({
  hosts
}: {
  hosts: readonly OwnerMessageHost[]
}): React.JSX.Element {
  const t = useTranslate()
  const computers = hosts
    .map((host) => host.name ?? t('activityInbox.thisComputer', 'this computer'))
    .join(', ')
  return (
    <ActivityInboxReadFailed
      text={t(
        'activityInbox.messagesReadFailed',
        "Couldn't read agent messages from {{computers}}.",
        { computers }
      )}
      onRetry={retryOwnerMessages}
    />
  )
}

export function ActivityInboxMessagesOmitted({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="px-3 py-1.5 text-xs text-muted-foreground">
      {t(
        'activityInbox.messagesOmitted',
        '{{count}} more agent messages appear as you clear these.',
        { count, defaultValue_one: '{{count}} more agent message appears as you clear these.' }
      )}
    </div>
  )
}
