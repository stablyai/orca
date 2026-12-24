// What the Connect Slack dialog shows for a step waiting on Slack's approval page, once the shared
// state says how that approval went.
import { useEffect, useEffectEvent, useMemo } from 'react'
import { slackTeamState, useBotSlack, type BotSlackView } from '@/lib/bot-slack-state'
import type { Bot } from '../../../../../shared/bot-types'
import {
  followSlackAdmin,
  slackAdminAsked,
  slackOrcaShown
} from '../../../../../shared/bots/slack-orca-setup'
import type { ConnectorBotSlackStateResponse } from '../../../../../shared/connector-bot-slack-contract'
import { slackInstallState, useSlackLinkExpired } from './slack-install-link'
import type { BotSlackSetupStep } from './slack-setup-step'

export function slackSetupShownStep(
  step: BotSlackSetupStep,
  outcome: { installed: boolean; otherUser: boolean; uncertain: boolean; expired: boolean },
  slack: ConnectorBotSlackStateResponse | null
): BotSlackSetupStep {
  if (step.kind === 'prepare' || step.kind === 'admin') {
    if (outcome.installed) {
      return { kind: 'installed', teamId: step.teamId }
    }
    return outcome.uncertain ? { kind: 'uncertain', teamId: step.teamId } : step
  }
  if (step.kind === 'orca') {
    return outcome.installed
      ? { kind: 'installed', teamId: step.teamId }
      : slackOrcaShown(step, slack)
  }
  if (step.kind !== 'waiting' && step.kind !== 'ready') {
    return step
  }
  if (outcome.installed) {
    const setupState = step.link ? slackInstallState(step.link.authorizeUrl) : null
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
  teamId: string
): { installed: boolean; otherUser: boolean; uncertain: boolean } {
  const team = view.status === 'ready' ? slackTeamState(view.slack, teamId) : null
  return {
    // Still behind, on required or optional permissions: the approval this flow waits for isn't in.
    installed: team?.state === 'installed' && !team.updateNeeded && !team.updateAvailable,
    otherUser: team?.state === 'created' && team.oauthFailure === 'other_user',
    uncertain: team?.state === 'uncertain'
  }
}

/**
 * The approval outcome for `teamId` (null: no link), following the shared state while `follow` and
 * the outcome isn't in. Read even after the link expires: an approval that landed still wins. Ready
 * counts too: its link may have gone to another device without Copy link (a selection paste).
 */
export function useSlackApprovalOutcome(
  bot: Bot,
  teamId: string | null,
  follow: boolean,
  returnUrl: string | null,
  /** Another one starts the wait's time anew. */
  attempt: object | null
): { installed: boolean; otherUser: boolean; uncertain: boolean; view: BotSlackView } {
  const view = useBotSlack(
    bot,
    teamId !== null && follow
      ? (current) => {
          const outcome = slackApprovalOutcome(current, teamId)
          return !outcome.installed && !outcome.otherUser
        }
      : false,
    returnUrl,
    attempt
  )
  const outcome = teamId
    ? slackApprovalOutcome(view, teamId)
    : { installed: false, otherUser: false, uncertain: false }
  return { ...outcome, view }
}

/** The step to draw, from the one the setup is at and how Slack's approval went. */
export function useShownSlackStep(
  bot: Bot,
  step: BotSlackSetupStep
): { shown: BotSlackSetupStep; view: BotSlackView } {
  const linkStep = step.kind === 'waiting' || step.kind === 'ready' ? step : null
  const expired = useSlackLinkExpired(linkStep?.link?.expiresAt ?? null)
  const { installed, otherUser, uncertain, view } = useSlackApprovalOutcome(
    bot,
    step.kind === 'prepare' || step.kind === 'orca' || step.kind === 'admin'
      ? step.teamId
      : (linkStep?.teamId ?? null),
    (linkStep !== null && !expired) || step.kind === 'orca',
    step.kind === 'waiting' ? step.returnUrl : null,
    step.kind === 'orca' ? step : null
  )
  // Only a wait for Orca's approval reads more of the state than the outcome.
  const slack = step.kind === 'orca' && view.status === 'ready' ? view.slack : null
  // One object per outcome: callers keep the shown step across renders (the outage hook's state).
  const shown = useMemo(
    () => slackSetupShownStep(step, { installed, otherUser, uncertain, expired }, slack),
    [step, installed, otherUser, uncertain, expired, slack]
  )
  return { shown, view }
}

const windowVisible = (): boolean => document.visibilityState === 'visible'
const onWindowReturn = (returned: () => void): (() => void) => {
  window.addEventListener('focus', returned)
  return () => window.removeEventListener('focus', returned)
}

/** Checks for the admin's answer while the shown step waits for it. */
export function useSlackAdminWait(
  shown: BotSlackSetupStep,
  check: (teamId: string, accountId?: string) => Promise<void>
): void {
  const { teamId, accountId } = slackAdminAsked(shown)
  const onCheck = useEffectEvent(check)
  useEffect(
    () =>
      teamId
        ? followSlackAdmin(() => onCheck(teamId, accountId), windowVisible, onWindowReturn)
        : undefined,
    [teamId, accountId]
  )
}
