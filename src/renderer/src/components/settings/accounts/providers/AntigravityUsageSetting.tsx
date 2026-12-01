import React, { useId, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Label } from '../../../ui/label'
import { Switch } from '../../../ui/switch'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import {
  AntigravityUsageDisclaimerDialog,
  disableAntigravityUsageMeter,
  enableAntigravityUsageMeter
} from '../../../status-bar/usage/AntigravityUsageDisclaimerDialog'

/** Settings toggle for Antigravity background usage checks; turning on requires the risk dialog. */
export function AntigravityUsageSetting(): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  const enabled = useAppStore((s) => s.settings?.antigravityUsageEnabled === true)
  const [disclaimerOpen, setDisclaimerOpen] = useState(false)

  const title = t('accounts.antigravity.usageMeter.title', 'Show Antigravity usage meter')
  const description = t(
    'accounts.antigravity.usageMeter.description',
    "Off by default per the Antigravity team's guidance. Checks your remaining quota in the background to show it in the status bar. Turning this off only hides the meter; chats, terminals, and account switching continue to work normally."
  )

  return (
    <>
      <SearchableSetting
        title={title}
        description={description}
        keywords={['antigravity', 'agy', 'usage', 'quota', 'meter', 'rate limit', 'status bar']}
        className="flex items-start justify-between gap-4 py-3"
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor={switchId}>{title}</Label>
            <span className="inline-flex items-center gap-1 rounded-full border border-status-warning-border bg-status-warning-background px-2 py-0.5 text-[11px] font-medium leading-none text-status-warning-text">
              <AlertTriangle aria-hidden="true" className="size-2.5 shrink-0" />
              {t('antigravity.usage.ownRiskBadge', 'Use at your own risk')}
            </span>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          {enabled ? (
            <div className="mt-2 flex items-center gap-1.5 rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-1.5 text-xs text-status-warning-text">
              <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
              <span>
                {t(
                  'accounts.antigravity.usageMeter.enabledNote',
                  "Enabled at your own risk. Turn off anytime if you prefer to follow the Antigravity team's guidance."
                )}
              </span>
            </div>
          ) : null}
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
      </SearchableSetting>

      <AntigravityUsageDisclaimerDialog
        open={disclaimerOpen}
        onOpenChange={setDisclaimerOpen}
        onConfirm={() => enableAntigravityUsageMeter(t)}
      />
    </>
  )
}
