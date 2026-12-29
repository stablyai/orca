import { translate } from '@/i18n/i18n'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import { missingBotResultsPlace } from '../../../../../shared/automations/bot-automation-target-edit'
import type { AutomationSaveContext } from './automation-save-context'

/** Why the target cannot be saved yet, or null when it can. */
export function botTargetError(target: AutomationBotTarget): string | null {
  switch (missingBotResultsPlace(target)) {
    case 'channel':
      return translate(
        'automations.botTarget.channelMissing',
        'Enter the channel to send results to.'
      )
    case 'linear':
      return translate(
        'automations.botTarget.linearIssueInvalid',
        'Enter the Linear issue to send results to, like ENG-123.'
      )
    case null:
      return null
  }
}

export function showAutomationValidationError(
  local: AutomationSaveContext['local'],
  message: string
): void {
  local.setEditorNoticeHost(null)
  local.setEditorNotice({
    message,
    recovery: null,
    severity: 'failure',
    validationDraft: local.draft
  })
}
