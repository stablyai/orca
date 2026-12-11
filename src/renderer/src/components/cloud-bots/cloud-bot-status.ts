// What turning a cloud bot on or pausing it says when the connector refuses, in plain words that
// point at the step to fix. A stale policy revision means the page re-reads the bot first.
import type { Translate } from '@/i18n/use-translate'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsFailureCopy } from './cloud-bots-call'

/** The bot changed since this page read it: re-read, then the person can try again. */
export function isStalePolicyRev(failure: CloudBotsFailure): boolean {
  return failure.code === 'policy_rev_conflict'
}

/** `provider`: whose login the bot runs on, `Claude` or `Codex` (cloudBotLoginProvider). */
export function cloudBotStateFailureCopy(
  failure: CloudBotsFailure,
  provider: string,
  t: Translate
): string {
  switch (failure.code) {
    case 'policy_rev_conflict':
      return t(
        'cloudBots.status.stale',
        'Someone changed this bot’s settings just now. Check them, then try again.'
      )
    case 'setup_required':
      return t(
        'cloudBots.status.needsChecks',
        'Run the setup checks below until they pass, then turn it on.'
      )
    case 'agent_login_required':
      return t(
        'cloudBots.status.needsLogin',
        'It needs a member’s {{provider}} login first. Use yours or ask a member under Agent login.',
        { provider }
      )
    case 'admission_closed':
      return t(
        'cloudBots.status.admissionClosed',
        'Orca Cloud isn’t taking new bot work for this team right now. Try again later.'
      )
    // Every other code reads as the shared copy. One case each and no default, so a code added to
    // the wire later fails to compile here until it's placed. `unknown` is the wire's fallback for a
    // code this build doesn't know (openEnum).
    case 'cancelled':
    case 'invalid_request':
    case 'unsupported_version':
    case 'request_id_conflict':
    case 'not_found':
    case 'unauthenticated':
    case 'team_required':
    case 'forbidden':
    case 'capability_required':
    case 'not_member':
    case 'bot_name_taken':
    case 'etag_conflict':
    case 'admins_only':
    case 'secret_not_swappable':
    case 'environment_has_secrets':
    case 'repo_not_accessible':
    case 'bot_not_enabled':
    case 'capacity':
    case 'budget':
    case 'spend_cap_reached':
    case 'rate_limited':
    case 'run_stopped':
    case 'run_finished':
    case 'attempt_seen_mismatch':
    case 'takeover_conflict':
    case 'takeover_not_active':
    case 'writer_generation_mismatch':
    case 'publication_writing':
    case 'approval_stale':
    case 'approver_not_independent':
    case 'approve_denied':
    case 'not_a_question':
    case 'image_unsupported':
    case 'ref_unreachable':
    case 'attempt_conflict':
    case 'entitlement':
    case 'consumer_mismatch':
    case 'consume_generation_mismatch':
    case 'agent_login_unavailable':
    case 'agent_usage_limited':
    case 'not_holder':
    case 'not_publishable':
    case 'merge_not_armed':
    case 'merge_policy_unmet':
    case 'artifact_expired':
    case 'taken_over':
    case 'route_scope_not_owned':
    case 'route_managed_by_schedule':
    case 'push_too_large':
    case 'unavailable':
    case 'internal':
    case 'signed_out':
    case 'not_available':
    case 'unreachable':
    case 'mfa_required':
    case 'invalid_params':
    case 'unknown':
      return cloudBotsFailureCopy(failure, t)
  }
}
