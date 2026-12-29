import React from 'react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import { retryOwnerMessages } from '@/lib/owner-messages/owner-messages'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import {
  ACTIVITY_INBOX_VIEW_VALUES,
  type ActivityInboxView
} from '#shared/agent-status/presentation/agents-view-thread-filters'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export function ActivityInboxViewSwitch({
  view,
  failedHosts,
  omitted
}: {
  view: ActivityInboxView
  failedHosts: readonly ExecutionHostId[]
  omitted: number
}): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<ActivityInboxView, string> = {
    all: t('activityInbox.viewAll', 'All'),
    messages: t('activityInbox.viewMessages', 'Messages'),
    notifications: t('activityInbox.viewNotifications', 'Notifications')
  }
  const computers = useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    failedHosts.map((hostId) => selectExecutionHostDisplayLabel(state, hostId, { t })).join(', ')
  )
  const showsMessages = view !== 'notifications'
  return (
    <>
      <div className="shrink-0 px-2 pt-0.5 pb-1.5">
        <ToggleGroup
          type="single"
          variant="segmented-pill"
          aria-label={t('activityInbox.view', 'Show')}
          value={view}
          onValueChange={(value) => {
            const next = ACTIVITY_INBOX_VIEW_VALUES.find((candidate) => candidate === value)
            if (next) {
              appStoreActions.setActivityInboxView(next)
            }
          }}
        >
          {ACTIVITY_INBOX_VIEW_VALUES.map((value) => (
            <ToggleGroupItem key={value} value={value}>
              {labels[value]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {showsMessages && failedHosts.length > 0 ? (
        <div
          role="alert"
          className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground"
        >
          <span className="min-w-0 flex-1">
            {t(
              'activityInbox.messagesReadFailed',
              "Couldn't read agent messages from {{computers}}.",
              {
                computers
              }
            )}
          </span>
          <Button variant="outline" size="xs" onClick={retryOwnerMessages}>
            {t('activityInbox.retryRead', 'Retry')}
          </Button>
        </div>
      ) : null}
      {showsMessages && omitted > 0 ? (
        <div className="px-3 py-1.5 text-xs text-muted-foreground">
          {t(
            'activityInbox.messagesOmitted',
            '{{count}} more agent messages appear as you clear these.',
            {
              count: omitted,
              defaultValue_one: '{{count}} more agent message appears as you clear these.'
            }
          )}
        </div>
      ) : null}
    </>
  )
}
