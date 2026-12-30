import type { AutomationRun } from '#shared/automations/history/automation-run'
import { getAutomationRunContent as getSharedAutomationRunContent } from '#shared/automations/history/automation-run-content'
import { getAutomationPrecheckSkipDetail } from '#shared/automations/launch/automation-precheck'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { automationRunErrorText } from './automation-run-error-copy'

export function getAutomationRunContent(run: AutomationRun, t: Translate = translate): string {
  const reason = automationRunErrorText(run)
  const content = getSharedAutomationRunContent(
    { ...run, error: reason },
    t('auto.components.automations.runContent.noOutput', 'No output.')
  )
  // A skip has no banner, so precheck output must not replace why the run was skipped.
  return (run.status === 'skipped_unavailable' || getAutomationPrecheckSkipDetail(run)?.problem) &&
    reason &&
    !run.outputSnapshot?.content.trim() &&
    content !== reason
    ? `${reason}\n\n${content}`
    : content
}
