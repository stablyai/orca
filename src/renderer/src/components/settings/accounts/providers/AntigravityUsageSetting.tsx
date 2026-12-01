import React, { useId, useState } from 'react'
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

/** Settings toggle for Antigravity usage display; turning on requires confirmation. */
export function AntigravityUsageSetting(): React.JSX.Element {
  const t = useTranslate()
  const switchId = useId()
  const enabled = useAppStore((s) => s.settings?.antigravityUsageEnabled === true)
  const [disclaimerOpen, setDisclaimerOpen] = useState(false)

  const title = t('accounts.antigravity.usageMeter.title', 'Show Antigravity usage')
  const description = t(
    'accounts.antigravity.usageMeter.description',
    'Not officially supported by Antigravity. Turn on at your own discretion.'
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
      </SearchableSetting>

      <AntigravityUsageDisclaimerDialog
        open={disclaimerOpen}
        onOpenChange={setDisclaimerOpen}
        onConfirm={() => enableAntigravityUsageMeter(t)}
      />
    </>
  )
}
