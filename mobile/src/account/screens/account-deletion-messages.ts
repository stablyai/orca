import type {
  AccountDeletionPreview,
  AccountDeletionStartResult
} from '../../../../src/shared/orca-profiles/account-deletion'
import type { Translate } from '../../i18n/mobile-i18n'

export type AccountNotice = { title: string; message: string }

/** Why the account can't be deleted yet: the first team to leave, or that support has to do it. */
export function deletionBlocker({ teams }: AccountDeletionPreview, t: Translate): AccountNotice {
  const team = teams[0]
  if (!team) {
    return {
      title: t('account.delete.manualTitle', 'We can’t delete this account automatically'),
      message: t('account.delete.manualMessage', 'Email help@stably.ai and we’ll delete it.')
    }
  }
  const name = team.name ?? t('account.delete.unnamedTeam', 'a team')
  return team.role === 'owner'
    ? {
        title: t('account.delete.ownerTitle', 'You own {{name}}', { name }),
        message: t(
          'account.delete.ownerMessage',
          'Make someone else the owner and ask them to remove you, or delete the team.'
        )
      }
    : {
        title: t('account.delete.memberTitle', 'You’re in {{name}}', { name }),
        message: t(
          'account.delete.memberMessage',
          'Ask a team admin to remove you from the team, then delete your account.'
        )
      }
}

/** The account couldn't be checked, so there is nothing to ask yet. */
export function deletionCheckFailed(t: Translate): AccountNotice {
  return {
    title: t('account.delete.failedTitle', 'Couldn’t delete your account'),
    message: t(
      'account.delete.failedMessage',
      'Nothing was changed. Try again, or email help@stably.ai.'
    )
  }
}

/** The failures that come before anything is deleted. */
const NOTHING_CHANGED: readonly (string | undefined)[] = [
  'email_mismatch',
  'rate_limited',
  'reconnect_required',
  'unconfigured'
]

/** A deletion that may have happened; null when it surely did not. */
export function deletionDoubt(
  result: Extract<AccountDeletionStartResult, { status: 'started_with_problem' | 'failed' }>,
  t: Translate
): AccountNotice | null {
  if (result.status === 'started_with_problem') {
    return {
      title: t('account.delete.startedTitle', 'Deletion started, but hit a problem'),
      message: t('account.delete.startedMessage', 'Email help@stably.ai if you need help.')
    }
  }
  return NOTHING_CHANGED.includes(result.errorCode)
    ? null
    : {
        title: t('account.delete.unsureTitle', 'Couldn’t confirm deletion'),
        message: t(
          'account.delete.unsureMessage',
          'Check your internet connection and try again, or email help@stably.ai.'
        )
      }
}
