import type { ComponentType } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export type SourcePage = 'all' | 'issues' | 'pulls' | 'gitlab' | 'linear' | 'jira' | 'branches'

type EmptyCopy = { title: string; body: string }

function untouchedCopy(page: SourcePage, openOnly: boolean, t: Translate): EmptyCopy {
  const pasteLink = t('startPage.emptyPasteLink', 'Paste a link to use one from another project.')
  switch (page) {
    case 'issues':
      return {
        title: openOnly
          ? t('startPage.noOpenIssues', 'No open issues')
          : t('startPage.noIssues', 'No issues yet'),
        body: pasteLink
      }
    case 'pulls':
      return {
        title: openOnly
          ? t('startPage.noOpenPullRequests', 'No open pull requests')
          : t('startPage.noPullRequests', 'No pull requests yet'),
        body: pasteLink
      }
    case 'gitlab':
      return {
        title: t('startPage.noGitlab', 'No issues or merge requests'),
        body: t('startPage.noGitlabHelp', 'Try another filter, or paste a link.')
      }
    case 'linear':
      return {
        title: t('startPage.noLinearIssues', 'No Linear issues'),
        body: t('startPage.noLinearIssuesHelp', 'Try another workspace, or paste a link.')
      }
    case 'jira':
      return {
        title: t('startPage.findJiraIssue', 'Find a Jira issue'),
        body: t('startPage.sourceHint', 'Type to search, or paste a link.')
      }
    case 'branches':
      return { title: t('startPage.noBranches', 'No other branches'), body: branchHelp(t) }
    case 'all':
      return {
        title: t('startPage.noSourcesYet', 'Nothing to show yet'),
        body: t('startPage.sourceHint', 'Type to search, or paste a link.')
      }
  }
}

function branchHelp(t: Translate): string {
  return t('startPage.noBranchesHelp', "Branches that already have a workspace aren't listed.")
}

export function StartPageSourceEmpty({
  page,
  Icon,
  query,
  openOnly,
  onShowClosed
}: {
  page: SourcePage
  Icon: ComponentType<{ className?: string }>
  query: string
  openOnly: boolean
  onShowClosed: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const searched = query.trim()
  const { title, body } = searched
    ? {
        title: t('startPage.noMatchesFor', 'No matches for “{{query}}”', { query: searched }),
        body:
          page === 'branches'
            ? branchHelp(t)
            : t('startPage.noMatchesHelp', 'Try fewer words, or paste a link.')
      }
    : untouchedCopy(page, openOnly, t)
  return (
    <div
      role="status"
      className="flex flex-1 animate-in flex-col items-center justify-center gap-3 px-6 py-4 text-center duration-150 fade-in-0 motion-reduce:duration-0"
    >
      <Icon className="size-5 text-muted-foreground" />
      <div className="max-w-full space-y-1">
        <p className="line-clamp-2 text-[13px] font-medium break-words text-foreground">{title}</p>
        <p className="text-xs text-balance text-muted-foreground">{body}</p>
      </div>
      {!searched && openOnly && (page === 'issues' || page === 'pulls') ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onMouseDown={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            // cmdk must leave Enter to the button.
            if (event.key === 'Enter') {
              event.stopPropagation()
            }
          }}
          onClick={onShowClosed}
        >
          {page === 'issues'
            ? t('startPage.showClosedIssues', 'Show closed issues')
            : t('startPage.showClosedPullRequests', 'Show merged and closed')}
        </Button>
      ) : null}
    </div>
  )
}

/** One row, so a # that finds nothing doesn't cover the page while the task is being typed. */
export function TypedSourceEmpty({ query }: { query: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <p role="status" className="truncate px-3.5 py-3 text-xs text-muted-foreground">
      {query.trim()
        ? t('startPage.noMatchesFor', 'No matches for “{{query}}”', { query: query.trim() })
        : t('startPage.noTypedSources', 'No issues or pull requests yet')}
    </p>
  )
}
