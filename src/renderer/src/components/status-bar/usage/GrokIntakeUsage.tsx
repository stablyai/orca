import { useEffect, useState } from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GrokWeeklyUsage } from '../../../../../shared/bots/grok-intake'
import { ProviderIcon } from './provider-usage-panel'

export function GrokIntakeUsage({ target }: { target: RuntimeClientTarget }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const [usage, setUsage] = useState<GrokWeeklyUsage | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    let timer: number | undefined
    const load = () => {
      void callRuntimeRpc<GrokWeeklyUsage | null>(target, 'webhooks.grokUsage')
        .then(
          (result) => {
            if (active) {
              setUsage(result)
              setFailed(false)
            }
          },
          () => {
            if (active) {
              setFailed(true)
            }
          }
        )
        .then(() => {
          if (active) {
            timer = window.setTimeout(load, 5000)
          }
        })
    }
    load()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [target])

  const dateTime = new Intl.DateTimeFormat(locale, {
    timeZone: 'Asia/Tokyo',
    dateStyle: 'medium',
    timeStyle: 'medium'
  })
  const formatJst = (value: string) =>
    t('grokIntake.dateTimeJst', '{{timestamp}} JST', {
      timestamp: dateTime.format(new Date(value))
    })
  const note = usage?.note ?? t('grokIntake.defaultNote', 'Weekly quota · shared across apps')
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 3 })

  return (
    <div className="flex items-start gap-2.5 px-3.5 py-2.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
        <ProviderIcon provider="grok" />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex justify-between gap-2 text-sm font-medium">
          <span>{t('grokIntake.weeklyUsage', 'Grok (weekly limit)')}</span>
          <span className="shrink-0 tabular-nums">
            {usage
              ? percent.format(usage.used_percent / 100)
              : failed
                ? t('grokIntake.loadError', 'Could not load')
                : t('grokIntake.notReceived', 'No update yet')}
          </span>
        </div>
        {usage ? (
          <dl className="space-y-0.5 text-xs text-muted-foreground">
            <div className="flex justify-between gap-2">
              <dt>{t('grokIntake.nextReset', 'Next reset')}</dt>
              <dd>
                <time dateTime={usage.reset_at}>{formatJst(usage.reset_at)}</time>
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{t('grokIntake.lastUpdated', 'Last updated')}</dt>
              <dd>
                <time dateTime={usage.updated_at}>{formatJst(usage.updated_at)}</time>
              </dd>
            </div>
            {note ? (
              <div className="wrap-anywhere">
                <dt className="sr-only">{t('grokIntake.note', 'Note')}</dt>
                <dd>{note}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  )
}
