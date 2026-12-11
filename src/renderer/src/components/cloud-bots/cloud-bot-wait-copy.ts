// Words for why a run waits (DESIGN 3.1), as the server sends it. An unknown reason says nothing.
import type { Translate } from '@/i18n/use-translate'

/** Why a run waits (DESIGN 3.1), or null when the reason says nothing the phase doesn't. */
export function cloudBotWaitCopy(reason: string | null | undefined, t: Translate): string | null {
  if (!reason) {
    return null
  }
  if (reason.startsWith('task:')) {
    const tasks = reason.slice(5).split(',')
    return tasks.length > 1
      ? t('cloudBots.wait.tasks', 'Waiting for tasks {{tasks}}', { tasks: tasks.join(', ') })
      : t('cloudBots.wait.task', 'Waiting for task {{task}}', { task: tasks[0] })
  }
  if (reason.startsWith('publish_')) {
    return cloudBotPublishWaitCopy(reason.slice('publish_'.length), t)
  }
  switch (reason) {
    case 'capacity':
      return t('cloudBots.wait.capacity', 'Waiting for a free Orca Cloud machine')
    case 'budget':
      return t('cloudBots.wait.budget', 'Paused at the bot’s spend limit')
    case 'budget_unavailable':
      return t(
        'cloudBots.wait.budgetUnavailable',
        'Waiting for Orca Cloud to check the bot’s limits'
      )
    case 'agent_login_needed':
      return t('cloudBots.wait.agentLogin', 'Waiting for a new agent login')
    case 'agent_login_unverified':
      return t(
        'cloudBots.wait.agentLoginUnverified',
        'Waiting while Orca Cloud checks the agent login'
      )
    case 'agent_usage_limited':
      return t('cloudBots.wait.agentUsageLimited', 'The agent login hit its usage limit')
    case 'question':
      return t('cloudBots.wait.question', 'Waiting for an answer')
    case 'review':
      return t('cloudBots.wait.review', 'Waiting for approval')
    case 'no_reviewer':
      return t('cloudBots.wait.noReviewer', 'No one can approve this run')
    case 'blocker':
      return t('cloudBots.wait.blocker', 'Blocked')
    case 'host':
      return t('cloudBots.wait.host', 'Waiting for your computer')
    case 'checks':
      return t('cloudBots.wait.checks', 'Waiting for GitHub checks')
    case 'policy_missing':
      return t('cloudBots.wait.policyMissing', 'The bot’s settings couldn’t be read')
    case 'paused':
      return t('cloudBots.wait.paused', 'The bot is paused')
    case 'admission':
      return t('cloudBots.wait.admission', 'Orca Cloud isn’t starting new bot work right now')
    case 'base_unresolved':
      return t('cloudBots.wait.baseUnresolved', 'Waiting to find the starting commit')
    case 'pr_closed':
      return t('cloudBots.wait.prClosed', 'The pull request was closed')
    case 'merge_uncertain':
      return t('cloudBots.wait.mergeUncertain', 'Checking whether the merge went through')
    case 'merge_head_changed':
      return t(
        'cloudBots.wait.mergeHeadChanged',
        'The pull request changed, so the merge needs a new go-ahead'
      )
    default:
      return null
  }
}

/**
 * Why publication needs a person, for `publish_<code>` (PUBLISH_WAIT_CODES, a closed set). A generic
 * refusal reads as the general case.
 */
export function cloudBotPublishWaitCopy(code: string, t: Translate): string {
  switch (code) {
    case 'approval':
      return t('cloudBots.wait.publish.approval', 'Waiting for approval to open the pull request')
    case 'uncertain':
      return t('cloudBots.wait.publish.uncertain', 'Checking whether the pull request was opened')
    case 'head_mismatch':
      return t(
        'cloudBots.wait.publish.headMismatch',
        'The branch moved before the pull request opened'
      )
    case 'admission_closed':
      return t(
        'cloudBots.wait.publish.admissionClosed',
        'Orca Cloud isn’t opening pull requests right now'
      )
    case 'binding_incomplete':
    case 'not_accepted':
      return t('cloudBots.wait.publish.notReady', 'The change isn’t ready to publish yet')
    case 'bot_not_enabled':
      return t('cloudBots.wait.publish.botOff', 'The bot is off, so it can’t open the pull request')
    case 'integration_required':
      return t(
        'cloudBots.wait.publish.integrationRequired',
        'Waiting for the tasks’ changes to be combined first'
      )
    case 'no_workspace':
      return t('cloudBots.wait.publish.noWorkspace', 'The run’s cloud workspace is gone')
    case 'policy_rev_changed':
      return t(
        'cloudBots.wait.publish.settingsChanged',
        'The bot’s settings changed. Publish again to use them'
      )
    case 'publish_off':
      return t('cloudBots.wait.publish.off', 'Opening a pull request is off for this run')
    case 'run_already_published':
      return t(
        'cloudBots.wait.publish.alreadyPublished',
        'This run already opened its pull request'
      )
    case 'run_stopped':
      return t('cloudBots.wait.publish.stopped', 'The run was stopped')
    case 'stale_dependency':
      return t(
        'cloudBots.wait.publish.staleDependency',
        'An earlier task changed, so this change needs to catch up first'
      )
    // Sandbox Control's blocking refusals: only a person can publish this change.
    case 'workflow_change_needs_human':
      return t(
        'cloudBots.wait.publish.workflowNeedsPerson',
        'This change edits workflow files, so a person has to publish it. The changes are saved.'
      )
    case 'lfs_change_needs_human':
      return t(
        'cloudBots.wait.publish.lfsNeedsPerson',
        'This change touches Git LFS files, so a person has to publish it. The changes are saved.'
      )
    case 'lfs_check_failed':
      return t(
        'cloudBots.wait.publish.lfsCheckFailed',
        'Orca Cloud couldn’t confirm whether this change touches Git LFS files, so a person has to publish it. The changes are saved.'
      )
    case 'writer_changed':
      return t(
        'cloudBots.wait.publish.writerChanged',
        'Someone else is editing this work right now'
      )
    default:
      return t('cloudBots.wait.publish.failed', 'Orca Cloud couldn’t open the pull request')
  }
}
