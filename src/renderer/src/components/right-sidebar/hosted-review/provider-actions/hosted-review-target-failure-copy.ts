import type { Translate } from '@/i18n/use-translate'

export function targetFailureDetail(
  reason: 'target_unconfirmed' | 'target_permission',
  base: string | undefined,
  t: Translate
): string {
  return reason === 'target_unconfirmed'
    ? t(
        'sourceControl.createReviewFailure.targetUnconfirmed',
        'Orca could not confirm the target repository, so nothing was created. Refresh source control and try again.'
      )
    : t(
        'sourceControl.createReviewFailure.targetPermission',
        'GitHub does not allow this account to open a pull request against {{base}}.',
        { base }
      )
}
