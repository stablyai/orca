import type {
  AccountDeletionPreview,
  AccountDeletionPreviewResult,
  AccountDeletionStartResult
} from '../../../../src/shared/orca-profiles/account-deletion'
import type { Translate } from '../../i18n/mobile-i18n'

type Message = { title: string; message: string }

/** Why the account can't be deleted yet: the first team to leave, or that support has to do it. */
export function deletionBlocker({ teams }: AccountDeletionPreview, t: Translate): Message {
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

/** What to say when a deletion didn't start cleanly; `blocked` has its own sheet. */
export function deletionProblem(
  result: AccountDeletionPreviewResult | AccountDeletionStartResult,
  t: Translate
): Message | null {
  if (result.status === 'ok' || result.status === 'deleting' || result.status === 'blocked') {
    return null
  }
  if (result.status === 'started_with_problem') {
    return {
      title: t('account.delete.startedTitle', 'Deletion started, but hit a problem'),
      message: t('account.delete.startedMessage', 'Email help@stably.ai if you need help.')
    }
  }
  // Only these leave it open whether the account is still there.
  const unsure =
    'errorCode' in result && ['unknown_outcome', 'already_frozen'].includes(result.errorCode ?? '')
  return unsure
    ? {
        title: t('account.delete.unsureTitle', 'Couldn’t confirm deletion'),
        message: t('account.delete.unsureMessage', 'Email help@stably.ai before you try again.')
      }
    : {
        title: t('account.delete.failedTitle', 'Couldn’t delete your account'),
        message: t(
          'account.delete.failedMessage',
          'Nothing was changed. Try again, or email help@stably.ai.'
        )
      }
}
