import { translate } from '@/i18n/i18n'
import { AUTOMATION_RUN_FAILURE_COPY as EN } from '../../../../../shared/automations/history/automation-run-failure-copy'

// Why: the reason is an internal detector id; people need to know what the agent is waiting for.
export function blockedAgentText(reason: string, agentLabel: string | undefined): string {
  const kind = reason.replace(/^(agent|codex)-/, '')
  switch (kind) {
    case 'trust-workspace':
      return agentLabel
        ? translate(
            'automations.runFailures.blocked.trustWorkspaceNamed',
            '{{agent}} is waiting for you to trust this folder.',
            { agent: agentLabel }
          )
        : translate(
            'automations.runFailures.blocked.trustWorkspace',
            'The agent is waiting for you to trust this folder.'
          )
    case 'update-prompt':
      return translate(
        'automations.runFailures.blocked.update',
        'The agent is waiting for you to answer an update prompt.'
      )
    case 'cwd-prompt':
      return translate(
        'automations.runFailures.blocked.folder',
        'The agent is asking which folder to work in.'
      )
    case 'model-migration-prompt':
      return translate(
        'automations.runFailures.blocked.model',
        'The agent is asking you to choose a model.'
      )
    case 'hooks-review-prompt':
      return translate('automations.runFailures.hooksReviewBlocked', EN.hooksReviewBlocked)
    case 'approval-prompt':
      return translate(
        'automations.runFailures.blocked.approval',
        'The agent is waiting for you to approve an action.'
      )
    case 'sign-in-prompt':
      return translate(
        'automations.runFailures.blocked.signIn',
        'The agent is waiting for you to sign in.'
      )
    default:
      return translate(
        'automations.runFailures.blocked.prompt',
        'The agent stopped at a prompt that needs your answer.'
      )
  }
}
