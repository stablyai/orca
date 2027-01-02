import type { ReactNode } from 'react'
import {
  getBranchPrefixIssue,
  isCustomBranchPrefixTooLong,
  MAX_CUSTOM_BRANCH_PREFIX_LENGTH,
  normalizeBranchPrefix
} from '#shared/git/branches/branch-prefix'
import { useTranslate } from '@/i18n/use-translate'

type BranchPrefixFeedbackProps = {
  rawPrefix: string
  isGitUsername: boolean
  hostPlatform: NodeJS.Platform | null
}

export function BranchPrefixFeedback({
  rawPrefix,
  isGitUsername,
  hostPlatform
}: BranchPrefixFeedbackProps): ReactNode {
  const t = useTranslate()
  const issue = getBranchPrefixIssue(rawPrefix, hostPlatform)
  const normalized = normalizeBranchPrefix(rawPrefix)

  let message: ReactNode = null
  if (issue) {
    message = (
      <span className="text-destructive">
        {t(
          'auto.components.settings.BranchPrefixFeedback.6c40c0908f',
          'Prefix cannot contain spaces or special characters like ~ ^ : ? * [ \\'
        )}
      </span>
    )
  } else if (!isGitUsername && isCustomBranchPrefixTooLong(rawPrefix)) {
    message = (
      <span className="text-destructive">
        {t(
          'components.settings.git.branchPrefixTooLong',
          'Prefix must be {{max}} characters or fewer.',
          { max: MAX_CUSTOM_BRANCH_PREFIX_LENGTH }
        )}
      </span>
    )
  } else if (normalized) {
    message = (
      <span className="text-muted-foreground">
        {t(
          'auto.components.settings.BranchPrefixFeedback.64d70b156a',
          'Branches will be named {{example}}',
          { example: `${normalized}/feature` }
        )}
      </span>
    )
  } else if (rawPrefix.trim()) {
    message = (
      <span className="text-muted-foreground">
        {t('auto.components.settings.BranchPrefixFeedback.808f9a726e', 'No prefix will be applied')}
      </span>
    )
  }

  // Reserve height so typing feedback cannot reflow the settings below.
  return <p className="min-h-4 text-xs">{message}</p>
}
