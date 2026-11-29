// What the Connect Slack dialog shows for a step waiting on Slack's approval page, once the shared
// state says how that approval went.
import { slackTeamState, type BotSlackView } from '@/lib/bot-slack-state'
import { slackInstallState } from './slack-install-link'
import type { BotSlackSetupStep, SlackSetupLink } from './slack-setup-step'

export function slackSetupShownStep(
  step: BotSlackSetupStep,
  outcome: { installed: boolean; otherUser: boolean; expired: boolean }
): BotSlackSetupStep {
  if (step.kind !== 'waiting' && step.kind !== 'ready') {
    return step
  }
  if (outcome.installed) {
    const setupState = slackInstallState(step.link.authorizeUrl)
    return { kind: 'installed', teamId: step.teamId, ...(setupState ? { setupState } : {}) }
  }
  if (outcome.otherUser) {
    return { kind: 'other-user', teamId: step.teamId }
  }
  return outcome.expired ? { kind: 'expired', teamId: step.teamId } : step
}

/** How the approval for `teamId` went, from the shared Slack state; neither while it waits. */
export function slackApprovalOutcome(
  view: BotSlackView,
  teamId: string,
  link: SlackSetupLink,
  account: string | null
): { installed: boolean; otherUser: boolean } {
  const team =
    view.status === 'ready' &&
    view.request >= link.since &&
    view.account === link.account &&
    link.account === account
      ? slackTeamState(view.slack, teamId)
      : null
  if (!team || !('appId' in team) || team.appId !== link.appId) {
    return { installed: false, otherUser: false }
  }
  return {
    // Still behind, on required or optional permissions: the approval this flow waits for isn't in.
    installed: team.state === 'installed' && !team.updateNeeded && !team.updateAvailable,
    otherUser: team.state === 'created' && team.oauthFailure === 'other_user'
  }
}
