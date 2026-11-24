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
    default:
      return cloudBotsFailureCopy(failure, t)
  }
}
