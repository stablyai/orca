// What the Connect Slack dialog shows for a step waiting on Slack's approval page, once the shared
// state says how that approval went.
import { useMemo } from 'react'
import {
  slackTeamState,
  useBotSlackSnapshot,
  useFollowBotSlack,
  type BotSlackView
} from '@/lib/bot-slack-state'
import { useStableBotRef, type BotRef } from '@/lib/bot-hosts'
import { slackInstallState, useSlackLinkExpired } from './slack-install-link'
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

export function useSlackSetupShownStep(
  bot: BotRef,
  step: BotSlackSetupStep,
  account: string | null
): { step: BotSlackSetupStep; view: BotSlackView } {
  const linkStep = step.kind === 'waiting' || step.kind === 'ready' ? step : null
  const expired = useSlackLinkExpired(linkStep?.link.expiresAt ?? null)
  const ref = useStableBotRef(bot)
  const view = useBotSlackSnapshot(ref)
  // Even after expiry, a matching approval that has landed wins.
  const { installed, otherUser } = linkStep
    ? slackApprovalOutcome(view, linkStep.teamId, linkStep.link, account)
    : { installed: false, otherUser: false }
  useFollowBotSlack(
    ref,
    view,
    linkStep !== null && !expired && !installed && !otherUser,
    step.kind === 'waiting' ? step.returnUrl : null
  )
  // The outage hook keeps the shown step across renders.
  const shown = useMemo(
    () => slackSetupShownStep(step, { installed, otherUser, expired }),
    [step, installed, otherUser, expired]
  )
  return { step: shown, view }
}
