import { AUTOMATION_RUN_FAILURE_COPY as EN } from '../../../src/shared/automations/history/automation-run-failure-copy'
import type { Translate } from '../i18n/mobile-i18n'

// Why: the prompt is an internal detector id; people need to know what the agent is waiting for.
export function blockedAgentText(prompt: string, t: Translate): string {
  switch (prompt) {
    case 'trust-workspace':
      return t(
        'automations.runFailures.blocked.trustWorkspace',
        'The agent is waiting for you to trust this folder.'
      )
    case 'update-prompt':
      return t(
        'automations.runFailures.blocked.update',
        'The agent is waiting for you to answer an update prompt.'
      )
    case 'cwd-prompt':
      return t(
        'automations.runFailures.blocked.folder',
        'The agent is asking which folder to work in.'
      )
    case 'model-migration-prompt':
      return t(
        'automations.runFailures.blocked.model',
        'The agent is asking you to choose a model.'
      )
    case 'hooks-review-prompt':
      return t('automations.runFailures.hooksReviewBlocked', EN.hooksReviewBlocked)
    case 'approval-prompt':
      return t(
        'automations.runFailures.blocked.approval',
        'The agent is waiting for you to approve an action.'
      )
    case 'sign-in-prompt':
      return t('automations.runFailures.blocked.signIn', 'The agent is waiting for you to sign in.')
    default:
      return t(
        'automations.runFailures.blocked.prompt',
        'The agent stopped at a prompt that needs your answer.'
      )
  }
}
