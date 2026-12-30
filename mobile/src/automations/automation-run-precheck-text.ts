import type { AutomationPrecheckSkipDetail } from '../../../src/shared/automations/launch/automation-precheck'
import type { Translate } from '../i18n/mobile-i18n'

export function automationRunPrecheckSkipText(
  { problem, exitCode, stderrLine }: AutomationPrecheckSkipDetail,
  t: Translate
): string {
  if (problem) {
    const label =
      problem === 'timedOut'
        ? t('automations.runFailures.precheckTimedOut', 'Precheck timed out')
        : t('automations.runFailures.precheckDidNotFinish', "Precheck didn't finish")
    return stderrLine ? `${label} · ${stderrLine}` : label
  }
  return exitCode === null
    ? stderrLine
    : t('automations.runFailures.precheckExitLine', 'Exit {{exitCode}} · {{line}}', {
        exitCode,
        line: stderrLine
      })
}
