import { useEffect, useState } from 'react'
import { GitPullRequest, Link2 } from 'lucide-react-native'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { shortRefLabel } from '../../../../../../src/shared/source-control/short-ref-label'
import { normalizeHostedReviewHeadRef } from '../../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import { fetchWorktreeGitHubPRLink } from '../../creation/mobile-pr-link'
import { ListGroup, ListRow } from '../../../../components/list/ListGroup'
import { MobileStateView } from '../../../../components/feedback/MobileStateView'
import type { MobilePrTab } from '../use-mobile-pr-tab'

type Props = {
  tab: MobilePrTab
  branchCompare: { commitsAhead?: number; baseRef: string } | null
}

// No PR yet: say what is ready to go; the bottom action creates, linking stays the quiet way out.
export function PrTabEmptyState({ tab, branchCompare }: Props) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { client, worktreeId } = tab
  const isGitLab = tab.provider === 'gitlab'
  const gitBranch = tab.gitBranch ? normalizeHostedReviewHeadRef(tab.gitBranch) : null
  // A persisted link whose PR no longer resolves gets named, so the user knows why it vanished.
  const [orphanLinkedState, setOrphanLinkedState] = useState<{
    provider: 'github' | 'gitlab'
    number: number
  } | null>(null)
  const orphanLinkedPR =
    orphanLinkedState?.provider === tab.provider ? orphanLinkedState.number : null

  useEffect(() => {
    let cancelled = false
    if (!client) {
      setOrphanLinkedState(null)
      return
    }
    const currentProvider = tab.provider
    void fetchWorktreeGitHubPRLink(client, worktreeId)
      .then((link) => {
        if (!cancelled) {
          const number = currentProvider === 'gitlab' ? link.linkedGitLabMR : link.linkedPR
          setOrphanLinkedState(number !== null ? { provider: currentProvider, number } : null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOrphanLinkedState(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, tab.provider, worktreeId])

  const commits = branchCompare?.commitsAhead
  const body = orphanLinkedPR
    ? isGitLab
      ? t(
          'pullRequest.prSidebarCreateEmptyState.refreshOrCreateMr',
          'Refresh to check again, or create a new MR for this branch.'
        )
      : t(
          'pullRequest.prSidebarCreateEmptyState.refreshOrCreate',
          'Refresh to check again, or create a new PR for this branch.'
        )
    : gitBranch && branchCompare && commits !== undefined && commits > 0
      ? commits === 1
        ? t(
            'pullRequest.emptyState.commitsReady_one',
            '{{count}} commit on {{branch}} is ready to go into {{base}}.',
            { count: commits, branch: gitBranch, base: shortRefLabel(branchCompare.baseRef) }
          )
        : t(
            'pullRequest.emptyState.commitsReady_other',
            '{{count}} commits on {{branch}} are ready to go into {{base}}.',
            { count: commits, branch: gitBranch, base: shortRefLabel(branchCompare.baseRef) }
          )
      : gitBranch
        ? isGitLab
          ? t(
              'pullRequest.prSidebarCreateEmptyState.branchNotLinkedMr',
              '{{branch}} is not linked to an open MR.',
              { branch: gitBranch }
            )
          : t(
              'pullRequest.prSidebarCreateEmptyState.branchNotLinked',
              '{{branch}} is not linked to an open PR.',
              { branch: gitBranch }
            )
        : isGitLab
          ? t(
              'pullRequest.prSidebarCreateEmptyState.currentBranchNotLinkedMr',
              'The current branch is not linked to an open MR.'
            )
          : t(
              'pullRequest.prSidebarCreateEmptyState.currentBranchNotLinked',
              'The current branch is not linked to an open PR.'
            )
  return (
    <>
      <MobileStateView
        icon={GitPullRequest}
        title={
          orphanLinkedPR
            ? isGitLab
              ? t(
                  'pullRequest.prSidebarCreateEmptyState.linkedMrUnavailable',
                  'Linked MR !{{number}} unavailable',
                  { number: orphanLinkedPR }
                )
              : t(
                  'pullRequest.prSidebarCreateEmptyState.linkedPrUnavailable',
                  'Linked PR #{{number}} unavailable',
                  { number: orphanLinkedPR }
                )
            : isGitLab
              ? t('pullRequest.emptyState.titleMr', 'No merge request yet')
              : t('pullRequest.emptyState.title', 'No pull request yet')
        }
        message={body}
      />
      <ListGroup>
        <ListRow
          key="link"
          title={
            isGitLab
              ? t(
                  'pullRequest.prSidebarCreateEmptyState.linkExistingMergeRequest',
                  'Link merge request'
                )
              : t(
                  'pullRequest.prSidebarCreateEmptyState.linkExistingPullRequest',
                  'Link pull request'
                )
          }
          leading={<Link2 size={18} color={colors.textSecondary} strokeWidth={2} />}
          disabled={!client}
          onPress={tab.openLinkPrSheet}
        />
      </ListGroup>
    </>
  )
}
