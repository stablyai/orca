import React, { useCallback, useMemo, useState } from 'react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Button } from '@/components/ui/button'
import { useGitHubWorkItemDetails } from '@/components/github-item-dialog/load-item-details/use-github-work-item-details'
import { useTranslate } from '@/i18n/use-translate'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getPRCommentPresentationClasses } from '../comments/pr-comment-presentation'

// Same fold rule as the mobile PR tab: a few lines, toggle only when the body is taller.
const COLLAPSED_DESCRIPTION_HEIGHT = 96

export function ChecksPanelPRDescription({
  pr,
  repo
}: {
  pr: PRInfo
  repo: { id: string; path: string }
}): React.JSX.Element | null {
  const t = useTranslate()
  const presentation = useMemo(() => getPRCommentPresentationClasses(), [])
  // Reuse the PR page's details read so both share one cache entry and request.
  const workItem = useMemo<GitHubWorkItem>(
    () => ({
      id: pr.url,
      type: 'pr',
      number: pr.number,
      title: pr.title,
      state: pr.state,
      url: pr.url,
      labels: [],
      updatedAt: pr.updatedAt,
      author: null,
      headSha: pr.headSha,
      repoId: repo.id
    }),
    [pr.url, pr.number, pr.title, pr.state, pr.updatedAt, pr.headSha, repo.id]
  )
  const { details, detailsPending, error } = useGitHubWorkItemDetails({
    workItem,
    repoPath: repo.path,
    effectiveRepoId: repo.id
  })
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)
  // Images and code blocks settle after first paint; the observer also reports the first size.
  const measureContent = useCallback((node: HTMLDivElement) => {
    const observer = new ResizeObserver(() =>
      setOverflows(node.offsetHeight > COLLAPSED_DESCRIPTION_HEIGHT)
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const body = details?.body.trim() ? details.body : ''
  // Empty body, or no repo context to read it: nothing to show.
  if ((details && !body) || (!details && !detailsPending && !error)) {
    return null
  }
  return (
    <div className="border-b border-border">
      <div className={presentation.sectionHeader}>
        <span className={presentation.sectionHeaderLabel}>
          {t('auto.components.right.sidebar.ChecksPanel.prDescription', 'Description')}
        </span>
      </div>
      {body ? (
        <div className="px-3 py-2.5">
          <div
            className="overflow-hidden"
            style={expanded ? undefined : { maxHeight: COLLAPSED_DESCRIPTION_HEIGHT }}
          >
            <div ref={measureContent} className="text-[13px] leading-relaxed text-foreground">
              <CommentMarkdown
                content={body}
                bodyImageUrls={details?.bodyImageUrls}
                variant="document"
                className={presentation.commentBodyMarkdown}
              />
            </div>
          </div>
          {overflows ? (
            <Button
              type="button"
              variant="link-muted"
              size="inlineText"
              className="mt-1"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded
                ? t('auto.components.right.sidebar.ChecksPanel.prDescriptionShowLess', 'Show less')
                : t('auto.components.right.sidebar.ChecksPanel.prDescriptionShowMore', 'Show more')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="px-3 py-2.5 text-[11px] text-muted-foreground">
          {error
            ? t(
                'auto.components.right.sidebar.ChecksPanel.prDescriptionLoadFailed',
                'Could not load description.'
              )
            : t(
                'auto.components.right.sidebar.ChecksPanel.prDescriptionLoading',
                'Loading description…'
              )}
        </div>
      )}
    </div>
  )
}
