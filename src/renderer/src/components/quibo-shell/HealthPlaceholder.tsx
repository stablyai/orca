import type React from 'react'
import { Trans } from 'react-i18next'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

/** Stands in for a health number with no reading yet, so it is never mistaken for a real 0. */
export function HealthPlaceholder({ checking }: { checking: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span data-health-placeholder="">
      <span aria-hidden="true">–</span>
      <span className="sr-only">
        {checking
          ? t('quibo.shell.engine.checking', 'Checking…')
          : t('quibo.shell.health.unavailable', 'Unavailable')}
      </span>
    </span>
  )
}

export function WorkersPlaceholder({
  checking,
  of
}: {
  checking: boolean
  of: 'slots' | 'agents'
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Trans
      i18n={i18n}
      defaults={
        of === 'slots'
          ? t('quibo.shell.health.workerSlotsPending', 'Worker slots: <pending></pending>')
          : t('quibo.shell.sidebar.agentsRunningPending', 'Agents running: <pending></pending>')
      }
      components={{ pending: <HealthPlaceholder checking={checking} /> }}
    />
  )
}
