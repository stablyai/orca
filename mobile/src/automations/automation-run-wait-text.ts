import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomationRun } from './automation-reply-schema'

/** What a waiting run is blocked on; null unless the run waits for the user. */
export function automationRunWaitText(run: MobileAutomationRun, t: Translate): string | null {
  if (run.status !== 'waiting_for_input') {
    return null
  }
  const detail = run.waitingForInput?.detail
  const kind = run.waitingForInput?.kind
  const summary =
    kind === 'question'
      ? t(
          'automations.mobile.waitingQuestion',
          'The agent asked a question and is waiting for your answer.'
        )
      : kind === 'approval'
        ? t(
            'automations.mobile.waitingApproval',
            'The agent is waiting for you to approve an action.'
          )
        : kind === 'workflow_approval'
          ? t(
              'automations.mobile.waitingWorkflowApproval',
              'The workflow is waiting for you to choose how to continue.'
            )
          : kind === 'hooks_review'
            ? t(
                'automations.mobile.waitingHooksReview',
                'The agent is waiting for you to review new or changed hooks.'
              )
            : t('automations.mobile.waitingPrompt', 'The agent is waiting for your input.')
  return detail ? `${summary}\n${detail}` : summary
}
