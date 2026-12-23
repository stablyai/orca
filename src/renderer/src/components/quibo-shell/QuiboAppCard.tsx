import type React from 'react'
import { FolderGit2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { QuiboAppSessionCounts } from './QuiboAppDetail'
import type { QuiboApp } from './quibo-org-apps'
import type { QuiboAppGithubFacts } from './use-quibo-app-github-facts'

function descriptionText(facts: QuiboAppGithubFacts, t: Translate): string {
  switch (facts.status) {
    case 'ready':
      return (
        facts.description ?? t('quibo.shell.apps.github.noDescription', 'No description on GitHub')
      )
    case 'loading':
      return t('quibo.shell.apps.github.loading', 'Reading GitHub…')
    case 'not-github':
      return t('quibo.shell.apps.github.notGitHub', 'Not on GitHub, or its address is not known')
    case 'not-found':
      return t(
        'quibo.shell.apps.github.notFound',
        'GitHub does not show this repository to the signed-in account'
      )
    case 'not-installed':
    case 'signed-out':
    case 'needs-update':
    case 'unavailable':
      return t('quibo.shell.apps.github.unread', 'Could not read GitHub')
  }
}

export function QuiboAppCard({
  app,
  facts,
  onOpen,
  onOpenWorkspace
}: {
  app: QuiboApp
  facts: QuiboAppGithubFacts
  onOpen: () => void
  onOpenWorkspace: (worktreeId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { repoId, worktreeId } = app
  const reviews = facts.status === 'ready' ? facts.reviewRequested : null
  return (
    <div className="flex h-full flex-col rounded-lg border border-border bg-card transition-colors hover:bg-accent">
      <button
        type="button"
        data-quibo-app={app.id}
        onClick={onOpen}
        className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg px-3.5 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex w-full flex-wrap items-center gap-x-2 gap-y-1">
          <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-sm font-medium" title={app.name}>
            {app.name}
          </span>
          {facts.status === 'ready' ? (
            <Badge
              data-testid="quibo-app-open-prs"
              variant={facts.openPullRequests > 0 ? 'success' : 'compactMuted'}
            >
              {t('quibo.shell.apps.github.openPrs', '{{count}} open PRs', {
                count: facts.openPullRequests,
                defaultValue_one: '{{count}} open PR'
              })}
            </Badge>
          ) : null}
          {reviews ? (
            <Badge variant="compactOutline">
              {t('quibo.shell.apps.github.review', '{{value}} in review', { value: reviews })}
            </Badge>
          ) : null}
        </span>
        <span
          data-testid="quibo-app-description"
          className="line-clamp-2 w-full text-xs text-muted-foreground"
        >
          {descriptionText(facts, t)}
        </span>
      </button>
      <div className="flex min-h-9 flex-wrap items-center gap-2 px-3.5 pb-2.5 text-xs text-muted-foreground">
        <QuiboAppSessionCounts app={app} />
        {worktreeId ? (
          <Button
            size="xs"
            variant="outline"
            className="ml-auto"
            onClick={() => onOpenWorkspace(worktreeId)}
          >
            {t('quibo.shell.apps.openWorkspace', 'Open workspace')}
          </Button>
        ) : (
          <span>
            {repoId
              ? t('quibo.shell.apps.noWorkspaceShort', 'No open workspace')
              : t('quibo.shell.apps.notAdded', 'Not added')}
          </span>
        )}
      </div>
    </div>
  )
}
