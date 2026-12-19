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
  return ranOn ? (
    <AutomationRunMetaPart
      text={automationRunRanOnLabel(ranOn, t)}
      title={ranOn.why}
      separator={separator}
    />
  ) : null
}

/** One part of a run's meta line, followed by its separator; nothing when it has no text. */
export function AutomationRunMetaPart(props: {
  text: React.ReactNode
  title?: string
  separator: React.ReactNode
}): React.JSX.Element | null {
  return props.text ? (
    <span title={props.title}>
      {props.text}
      {props.separator}
    </span>
  ) : null
}
