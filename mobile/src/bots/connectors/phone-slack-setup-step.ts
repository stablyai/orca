// Each step of Connect Slack on the phone, and what it shows once the shared state says how Slack's
// approval went.
import {
  slackOrcaShown,
  type SlackAddingStep,
  type SlackAdminStep,
  type SlackOrcaStep
} from '../../../../src/shared/bots/slack-orca-setup'
import { slackTeamState } from '../../../../src/shared/connector-bot-slack-contract'
import type { InstallLink } from './phone-slack-install-wait'
import type { PhoneSlackView } from './use-phone-bot-slack'

export type PhoneSlackSetupStep =
  | { kind: 'checking' }
  /** Workspaces the host's other bots are in, as the desktop asks when there is more than one. */
  | { kind: 'pick'; teamIds: readonly string[] }
  /** `ownApproval`: Orca is allowed there, yet Slack wants this bot approved by itself. */
  | { kind: 'prepare'; teamId: string; update: boolean; ownApproval?: true }
  /** `teamId`: the workspace whose token lapsed. `unsure`: Slack refused, yet this bot's app was never
   *  made there, so no token may ever have been saved. */
  | {
      kind: 'token'
      reconnect: boolean
      error: string | null
      teamId?: string
      unsure?: true
      only?: true
    }
  | { kind: 'setting-up' }
  | SlackAddingStep
  | SlackOrcaStep
  | SlackAdminStep
  /** The app is made; `opened` once Slack's page was opened, so the install is watched for. */
  | { kind: 'ready'; teamId: string; link: InstallLink; opened: boolean }
  | { kind: 'expired'; teamId: string }
  /** Slack says a Slack user other than the token's approved the link. */
  | { kind: 'other-user'; teamId: string }
  | { kind: 'uncertain'; teamId: string }
  | { kind: 'installed'; teamId: string }
  /** `detail`: Slack's own reason for a refusal. */
  | { kind: 'failed'; code: string; detail?: string; teamId?: string }

export function phoneSlackShownStep(
  step: PhoneSlackSetupStep,
  view: PhoneSlackView,
  expired: boolean
): PhoneSlackSetupStep {
  const waited =
    (step.kind === 'prepare' ||
      step.kind === 'admin' ||
      step.kind === 'orca' ||
      (step.kind === 'ready' && step.opened)) &&
    view.status === 'ready'
      ? slackTeamState(view.slack, step.teamId)
      : null
  if (
    step.kind !== 'ready' &&
    step.kind !== 'prepare' &&
    step.kind !== 'admin' &&
    step.kind !== 'orca'
  ) {
    return step
  }
  // Still behind on permissions: the approval this flow waits for isn't in.
  if (waited?.state === 'installed' && !waited.updateNeeded && !waited.updateAvailable) {
    return { kind: 'installed', teamId: step.teamId }
  }
  if (step.kind === 'orca') {
    return slackOrcaShown(step, view.status === 'ready' ? view.slack : null)
  }
  if (step.kind === 'prepare' || step.kind === 'admin') {
    return waited?.state === 'uncertain' ? { kind: 'uncertain', teamId: step.teamId } : step
  }
  if (waited?.state === 'created' && waited.oauthFailure === 'other_user') {
    return { kind: 'other-user', teamId: step.teamId }
  }
  return expired ? { kind: 'expired', teamId: step.teamId } : step
}
