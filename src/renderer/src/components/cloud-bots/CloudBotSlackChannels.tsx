// The channels a cloud bot listens in, in one Slack workspace: the channels its app is in, a page at
// a time, each with a checkbox. Saving upserts the bot's Slack route for that workspace.
import React, { useState } from 'react'
import { Hash, Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import type { CloudBotsValue } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, cloudBotsFailureCopy } from './cloud-bots-call'
import { useCloudBotsQuery } from './use-cloud-bots-query'

type Channel = CloudBotsValue<'listSlackChannels'>['channels'][number]

export function CloudBotSlackChannels({
  botId,
  teamId,
  selected: initial,
  saving,
  onSave,
  onCancel
}: {
  botId: string
  teamId: string
  /** The channels the bot's route listens in now. */
  selected: readonly string[]
  saving: boolean
  /** Resolves true once saved; the picker closes then. */
  onSave: (channelIds: string[]) => Promise<boolean>
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const first = useCloudBotsQuery('listSlackChannels', { botId, teamId })
  // Later pages, read on Load more; the first page stays the query's.
  const [more, setMore] = useState<{ channels: Channel[]; nextCursor: string | null } | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initial))

  if (first.state === 'loading') {
    return (
      <div className="space-y-2 px-3 py-3">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
      </div>
    )
  }
  if (first.state === 'error') {
    return (
      <div className="px-3 py-3">
        <InlineError
          title={t('cloudBots.slack.channelsFailed', 'Couldn’t load the Slack channels.')}
          detail={cloudBotsFailureCopy(first.failure, t)}
          retryLabel={t('cloudBots.retry', 'Retry')}
          onRetry={first.reload}
        />
      </div>
    )
  }
  const channels = [...first.value.channels, ...(more?.channels ?? [])]
  const nextCursor = more ? more.nextCursor : first.value.nextCursor
  const loadMore = (): void => {
    if (!nextCursor || loadingMore) {
      return
    }
    setLoadingMore(true)
    setMoreError(null)
    void cloudBotsCall('listSlackChannels', { botId, teamId, cursor: nextCursor }).then(
      (result) => {
        setLoadingMore(false)
        if (result.ok) {
          setMore((previous) => ({
            channels: [...(previous?.channels ?? []), ...result.value.channels],
            nextCursor: result.value.nextCursor
          }))
        } else {
          setMoreError(cloudBotsFailureCopy(result.error, t))
        }
      }
    )
  }
  const toggle = (id: string, on: boolean): void =>
    setSelected((previous) => {
      const next = new Set(previous)
      if (on) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
  // With every page read, a chosen channel the app isn't in anymore still shows, so it can be cleared.
  const gone = nextCursor
    ? []
    : initial.filter((id) => !channels.some((channel) => channel.id === id))
  const unchanged = selected.size === initial.length && initial.every((id) => selected.has(id))
  return (
    <div className="space-y-2 px-3 py-3">
      {channels.length === 0 && gone.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'cloudBots.slack.noChannels',
            'The bot isn’t in any channel yet. In Slack, add it to a channel, then reload.'
          )}
        </p>
      ) : (
        <ul className="max-h-64 space-y-1 overflow-y-auto scrollbar-sleek">
          {channels.map((channel) => (
            <li key={channel.id}>
              <label className="flex items-center gap-2 py-0.5 text-sm">
                <Checkbox
                  checked={selected.has(channel.id)}
                  disabled={saving}
                  onCheckedChange={(state) => toggle(channel.id, state === true)}
                />
                {channel.isPrivate ? (
                  <Lock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <Hash aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{channel.name || channel.id}</span>
                {channel.isShared ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t('cloudBots.slack.shared', 'Shared with another company')}
                  </span>
                ) : null}
              </label>
            </li>
          ))}
          {gone.map((id) => (
            <li key={id}>
              <label className="flex items-center gap-2 py-0.5 text-sm text-muted-foreground">
                <Checkbox
                  checked={selected.has(id)}
                  disabled={saving}
                  onCheckedChange={(state) => toggle(id, state === true)}
                />
                <Hash aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{id}</span>
                <span className="shrink-0 text-xs">
                  {t('cloudBots.slack.gone', 'The bot isn’t in this channel now')}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {moreError ? <p className="text-xs text-destructive">{moreError}</p> : null}
      <div className="flex items-center gap-1.5">
        {nextCursor ? (
          <Button type="button" variant="ghost" size="xs" disabled={loadingMore} onClick={loadMore}>
            {t('cloudBots.slack.more', 'Load more')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => {
              setMore(null)
              first.reload()
            }}
          >
            {t('cloudBots.slack.reload', 'Reload')}
          </Button>
        )}
        <span className="flex-1" />
        <Button type="button" variant="ghost" size="xs" disabled={saving} onClick={onCancel}>
          {t('cloudBots.slack.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="xs"
          disabled={saving || selected.size === 0 || unchanged}
          onClick={() => {
            void onSave([...selected]).then((saved) => (saved ? onCancel() : undefined))
          }}
        >
          {t('cloudBots.slack.save', 'Save channels')}
        </Button>
      </div>
    </div>
  )
}
