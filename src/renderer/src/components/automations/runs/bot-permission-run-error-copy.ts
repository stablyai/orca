import { translate } from '@/i18n/i18n'
import { AUTOMATION_RUN_FAILURE_COPY as EN } from '../../../../../shared/automations/history/automation-run-failure-copy'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'

export const BOT_PERMISSION_RUN_ERROR_COPY = {
  botPermissionModeUnsupportedByAgent: (params: AutomationRun['errorParams']) => {
    const mode = params?.mode
    const agent = params?.agent
    return typeof mode === 'string' && typeof agent === 'string'
      ? translate(
          'automations.runFailures.botPermissionModeUnsupportedByAgent',
          EN.botPermissionModeUnsupportedByAgent,
          { mode, agent }
        )
      : null
  },
  botPermissionModeInvalid: (params: AutomationRun['errorParams']) => {
    const agent = params?.agent
    return typeof agent === 'string'
      ? translate('automations.runFailures.botPermissionModeInvalid', EN.botPermissionModeInvalid, {
          agent
        })
      : null
  },
  botPermissionModeIneligible: () =>
    translate('automations.runFailures.botPermissionModeIneligible', EN.botPermissionModeIneligible)
}
