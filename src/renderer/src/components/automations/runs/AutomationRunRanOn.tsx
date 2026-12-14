import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { automationRunRanOnLabel } from './automation-run-workspace-display'

/** Where a placed run ran, titled with the placement's reasons as worker-start --on explains them. */
export function AutomationRunRanOn({
  ranOn,
  separator
}: {
  ranOn: AutomationRun['ranOn']
  separator: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!ranOn) {
    return null
  }
  return (
    <span title={ranOn.why}>
      {automationRunRanOnLabel(ranOn, t)}
      {separator}
    </span>
  )
}
