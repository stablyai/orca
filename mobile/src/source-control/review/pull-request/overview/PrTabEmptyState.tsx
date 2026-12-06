import { useEffect, useState } from 'react'
import { GitPullRequest, Link2 } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { normalizeHostedReviewHeadRef } from '../../../../../../src/shared/source-control/hosted-review/hosted-review-refs'
import { fetchWorktreeGitHubPRLink } from '../../creation/mobile-pr-link'
import { EmptyState } from '../../../../ui/components/EmptyState'
import { ListRow } from '../../../../ui/components/ListRow'
import { ListSection } from '../../../../ui/components/ListSection'
import type { MobilePrTab } from '../use-mobile-pr-tab'

type Props = {
  tab: MobilePrTab
  branchCompare: { commitsAhead?: number; baseRef: string } | null
  /** On the hub's grouped page the Link row sits in a card. */
  grouped?: boolean
}

// No PR yet: say what is ready to go; the bottom action creates, linking stays the quiet way out.
export function PrTabEmptyState({ tab, branchCompare, grouped = false }: Props) {
  const t = useMobileTranslation()
  const { client, worktreeId } = tab
  const gitBranch = tab.gitBranch ? normalizeHostedReviewHeadRef(tab.gitBranch) : null
  // A persisted link whose PR no longer resolves gets named, so the user knows why it vanished.
  const [orphanLinkedPR, setOrphanLinkedPR] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!client) {
      setOrphanLinkedPR(null)
      return
    }
    void fetchWorktreeGitHubPRLink(client, worktreeId)
      .then((link) => {
        if (!cancelled) {
          setOrphanLinkedPR(link.linkedPR)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOrphanLinkedPR(null)
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, worktreeId])

  const commits = branchCompare?.commitsAhead
  const body = orphanLinkedPR
    ? t(
        'pullRequest.prSidebarCreateEmptyState.refreshOrCreate',
        'Refresh to check again, or create a new PR for this branch.'
      )
    : gitBranch && branchCompare && commits !== undefined && commits > 0
      ? commits === 1
        ? t(
            'pullRequest.emptyState.commitsReady_one',
            '{{count}} commit on {{branch}} is ready to go into {{base}}.',
            { count: commits, branch: gitBranch, base: branchCompare.baseRef }
          )
        : t(
            'pullRequest.emptyState.commitsReady_other',
            '{{count}} commits on {{branch}} are ready to go into {{base}}.',
            { count: commits, branch: gitBranch, base: branchCompare.baseRef }
          )
      : gitBranch
        ? t(
            'pullRequest.prSidebarCreateEmptyState.branchNotLinked',
            '{{branch}} is not linked to an open PR.',
            { branch: gitBranch }
          )
        : t(
            'pullRequest.prSidebarCreateEmptyState.currentBranchNotLinked',
            'The current branch is not linked to an open PR.'
          )
  return (
    <>
      <EmptyState
        icon={GitPullRequest}
        title={
          orphanLinkedPR
            ? t(
                'pullRequest.prSidebarCreateEmptyState.linkedPrUnavailable',
                'Linked PR #{{number}} unavailable',
                { number: orphanLinkedPR }
              )
            : t('pullRequest.emptyState.title', 'No pull request yet')
        }
        body={body}
        className="py-12"
      />
      <ListSection variant={grouped ? 'grouped' : 'plain'} className="pb-4">
        <ListRow
          key="link"
          title={t(
            'pullRequest.prSidebarCreateEmptyState.linkExistingPullRequest',
            'Link pull request'
          )}
          leading={{ kind: 'icon', icon: Link2 }}
          disabled={!client}
          onPress={tab.openLinkPrSheet}
        />
      </ListSection>
    </>
  )
}
