import { getAutomationPrecheckSkipDetail } from '../../../src/shared/automations/launch/automation-precheck'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomationRun } from './automation-reply-schema'

/** A skipped precheck's exit code and last stderr line; null for an ordinary skip with no stderr. */
export function automationRunPrecheckSkipText(
  run: Pick<MobileAutomationRun, 'status' | 'precheckResult'>,
  t: Translate
): string | null {
  const detail = getAutomationPrecheckSkipDetail(run)
  if (!detail) {
    return null
  }
  return detail.exitCode == null
    ? detail.stderrLine
    : t('automations.runFailures.precheckExitLine', 'Exit {{exitCode}} · {{line}}', {
        exitCode: detail.exitCode,
        line: detail.stderrLine
      })
}
