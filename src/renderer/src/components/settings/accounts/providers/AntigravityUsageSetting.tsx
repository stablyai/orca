import React, { useId, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import { runWithFinally } from '@/lib/run-with-finally'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  AntigravityUsageDisclaimerDialog,
  disableAntigravityUsageMeter,
  enableAntigravityUsageMeter
} from '../../../status-bar/usage/AntigravityUsageDisclaimerDialog'

/** Settings toggle for Antigravity usage display; turning on requires confirmation. */
export function AntigravityUsageSetting(): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  const enabled = useAppStore((s) => s.settings?.antigravityUsageEnabled === true)
  const antigravityUsage = useAppStore((s) => s.rateLimits.antigravity)
  const refreshAntigravityRateLimits = useAppStore((s) => s.refreshAntigravityRateLimits)
  const [disclaimerOpen, setDisclaimerOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)

  const title = t('accounts.antigravity.usageMeter.title', 'Show Antigravity usage')
  const description = t(
    'accounts.antigravity.usageMeter.description',
    'Not officially supported by Antigravity. Turn on at your own discretion.'
  )
  const buckets = antigravityUsage?.buckets ?? []
  const fallbackWindow = antigravityUsage?.weekly ?? antigravityUsage?.session ?? null
  const isFetching = refreshing || antigravityUsage?.status === 'fetching'
  const hasReading = buckets.length > 0 || fallbackWindow !== null
  const usageError = antigravityUsage?.status === 'error' ? (antigravityUsage.error ?? null) : null
  const unavailableReason =
    !hasReading && antigravityUsage?.status === 'unavailable'
      ? (antigravityUsage.error ?? null)
      : null

  const handleRefreshUsage = async (): Promise<void> => {
    setRefreshing(true)
    await runWithFinally(
      () => refreshAntigravityRateLimits(),
      () => setRefreshing(false)
    )
  }

  return (
    <>
      <SearchableSetting
        title={title}
        description={description}
        keywords={['antigravity', 'agy', 'usage', 'quota', 'meter', 'rate limit', 'status bar']}
        className="space-y-3 py-3"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1">
            <Label htmlFor={switchId}>{title}</Label>
            <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          </div>
          <Switch
            id={switchId}
            checked={enabled}
            className="mt-0.5 shrink-0"
            onCheckedChange={(checked) => {
              if (checked) {
                setDisclaimerOpen(true)
              } else {
                disableAntigravityUsageMeter(t)
              }
            }}
          />
        </div>

        {enabled ? (
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1 space-y-1">
              {buckets.length > 0 ? (
                buckets.map((bucket) => (
                  <div key={bucket.name} className="flex items-center gap-2 text-xs">
                    <Badge variant="secondary">
                      <span className="tabular-nums">{Math.round(bucket.usedPercent)}%</span>
                    </Badge>
                    <span className="truncate text-muted-foreground">{bucket.name}</span>
                  </div>
                ))
              ) : fallbackWindow ? (
                <div className="flex items-center gap-2 text-xs">
                  <Badge variant="secondary">
                    <span className="tabular-nums">{Math.round(fallbackWindow.usedPercent)}%</span>
                  </Badge>
                  <span className="text-muted-foreground">
                    {antigravityUsage?.weekly
                      ? t('accounts.antigravity.usageMeter.weekly', 'Weekly quota')
                      : t('accounts.antigravity.usageMeter.session', 'Session quota')}
                  </span>
                </div>
              ) : isFetching ? (
                <p className="text-xs text-muted-foreground">
                  {t('accounts.antigravity.usageMeter.checking', 'Checking usage…')}
                </p>
              ) : unavailableReason ? (
                <p className="text-xs text-muted-foreground">{unavailableReason}</p>
              ) : null}
              {usageError ? <p className="text-xs text-destructive">{usageError}</p> : null}
            </div>
            <Button
              variant="outline"
              size="xs"
              disabled={isFetching}
              onClick={() => void handleRefreshUsage()}
              className="shrink-0"
            >
              {isFetching ? (
                <Loader2 className="size-3 animate-spin" />
              ) : (
                <RefreshCw className="size-3" />
              )}
              {t('accounts.antigravity.usageMeter.refresh', 'Refresh usage')}
            </Button>
          </div>
        ) : null}
      </SearchableSetting>

      <AntigravityUsageDisclaimerDialog
        open={disclaimerOpen}
        onOpenChange={setDisclaimerOpen}
        onConfirm={() => enableAntigravityUsageMeter(t)}
      />
    </>
  )
}
