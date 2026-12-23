import type React from 'react'
import { Check } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboOnboardingStep } from './quibo-onboarding-progress'

export function QuiboOnboardingSlackRow(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border px-4 py-3">
      <div className="min-w-0 flex-1">
        <h3 className="text-sm font-medium">
          {t('quibo.shell.onboarding.slackTitle', 'Slack (chat, optional)')}
        </h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t(
            'quibo.shell.onboarding.slackDescription',
            'For chat and notifications, not a source of tickets. Quibo cannot connect Slack yet.'
          )}
        </p>
      </div>
      <Badge variant="outline">
        {t('quibo.shell.onboarding.notAvailable', 'Not available yet')}
      </Badge>
    </div>
  )
}

export type QuiboOnboardingSummaryRow = {
  step: QuiboOnboardingStep
  label: string
  value: string
  ready: boolean
}

export function QuiboOnboardingSummary({
  rows,
  onGo
}: {
  rows: readonly QuiboOnboardingSummaryRow[]
  onGo: (step: QuiboOnboardingStep) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <dl
      data-testid="quibo-onboarding-summary"
      className="divide-y divide-border rounded-lg border border-border"
    >
      {rows.map(({ step, label, value, ready }) => (
        <div key={step} className="flex items-center gap-3 px-4 py-2.5">
          <span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
            {ready ? (
              <Check className="size-4" />
            ) : (
              <span className="size-1.5 rounded-full bg-muted-foreground" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <dt className="text-[13px] font-medium">{label}</dt>
            <dd className="text-xs break-words text-muted-foreground">{value}</dd>
          </div>
          {ready ? null : (
            <Button type="button" size="sm" variant="outline" onClick={() => onGo(step)}>
              {t('quibo.shell.onboarding.setUp', 'Set up')}
              <span className="sr-only">{label}</span>
            </Button>
          )}
        </div>
      ))}
    </dl>
  )
}
