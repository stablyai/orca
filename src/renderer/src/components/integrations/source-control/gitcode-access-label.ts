import type {
  HostedReviewInfo,
  GitCodeConnectionStatus
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { Translate } from '@/i18n/use-translate'

export function gitCodeAccessLabel(
  access: GitCodeConnectionStatus['access'],
  t: Translate
): string {
  switch (access) {
    case 'not-installed':
      return t('gitcode.installCli', 'Install the GitCode CLI (gc) on this host.')
    case 'readable':
      return t('gitcode.readable', 'Repository readable')
    case 'no-repository':
      return t('gitcode.selectRepo', 'Select a GitCode repository')
    case 'unauthorized':
      return t('gitcode.loginCli', 'Run gc auth login on this host.')
    case 'forbidden':
      return t('gitcode.forbidden', 'GitCode denied repository access.')
    case 'not-found':
      return t('gitcode.notFound', 'Repository is missing or hidden from this account.')
    case 'unavailable':
      return t('gitcode.unavailable', 'GitCode connection unavailable')
  }
}

export function gitCodeReviewLabel(
  review: Pick<HostedReviewInfo, 'status' | 'mergeable'>,
  t: Translate
): string {
  const ci =
    review.status === 'failure'
      ? t('gitcode.ciFailed', 'CI failed')
      : review.status === 'success'
        ? t('gitcode.ciPassed', 'CI passed')
        : review.status === 'pending'
          ? t('gitcode.ciPending', 'CI pending')
          : t('gitcode.ciUnknown', 'CI status unknown')
  const conflicts =
    review.mergeable === 'CONFLICTING'
      ? t('gitcode.conflicts', 'Merge conflicts')
      : review.mergeable === 'MERGEABLE'
        ? t('gitcode.clean', 'No merge conflicts')
        : t('gitcode.conflictUnknown', 'Conflict status unknown')
  return [ci, conflicts].join(' · ')
}
