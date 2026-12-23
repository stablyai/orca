import type React from 'react'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { FolderPlus } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { GitHubRow } from '@/components/onboarding/IntegrationsStep'
import type { AddRepoDialogEntryRequest } from '@/components/sidebar/project-admission/dialog/add-repo-dialog-types'
import type { AddRepoDialogHostedController } from '@/components/sidebar/project-admission/host-selection/use-add-repo-hosted-controller'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { QuiboGithubRepositories } from '../../../../shared/quibo/github-repositories'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useQuiboOriginRepositories } from './use-quibo-origin-repositories'
import type { Repo } from '../../../../shared/repository/repo-types'
import { listQuiboGithubRepositoriesRpc } from './quibo-runtime-client'

const HostedAddRepoDialog = lazyWithRetry(
  () => import('@/components/sidebar/project-admission/dialog/AddRepoDialog'),
  { reloadKey: 'quibo-onboarding-add-repo' }
)

type Unlisted = Exclude<QuiboGithubRepositories['status'], 'ready'>

function describeUnlisted(status: Unlisted, computer: string, t: Translate): string {
  switch (status) {
    case 'not-installed':
      return t(
        'quibo.shell.onboarding.ghMissing',
        'GitHub’s command line tool (gh) is not installed on {{computer}}. Install it there, then try again.',
        { computer }
      )
    case 'signed-out':
      return t(
        'quibo.shell.onboarding.ghSignedOut',
        'GitHub is not signed in on {{computer}}. Run gh auth login in a terminal there, then try again.',
        { computer }
      )
    case 'needs-update':
      return t(
        'quibo.shell.onboarding.ghNeedsUpdate',
        'Quibo on {{computer}} cannot list GitHub repositories yet. Update it there, or add a repository by its address below.',
        { computer }
      )
    case 'unavailable':
      return t(
        'quibo.shell.onboarding.ghUnavailable',
        'Could not read your GitHub repositories. Check the connection, then try again.'
      )
  }
}

function RepositoryList({
  answer,
  addedKeys,
  onAdd
}: {
  answer: Extract<QuiboGithubRepositories, { status: 'ready' }>
  addedKeys: ReadonlySet<string>
  onAdd: (cloneUrl: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [search, setSearch] = useState('')
  const { repositories, hasMore } = answer
  if (repositories.length === 0) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t('quibo.shell.onboarding.noRepositories', 'This GitHub account has no repositories.')}
      </p>
    )
  }
  const shown = repositories.filter(({ fullName }) =>
    fullName.toLowerCase().includes(search.trim().toLowerCase())
  )
  const searchLabel = t('quibo.shell.onboarding.searchRepositories', 'Search repositories')
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        aria-label={searchLabel}
        placeholder={searchLabel}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <ul
        data-testid="quibo-onboarding-repositories"
        className="max-h-56 divide-y divide-border overflow-y-auto rounded-lg border border-border scrollbar-sleek"
      >
        {shown.map(({ fullName, cloneUrl, isPrivate }) => (
          <li key={fullName} className="flex min-h-11 items-center gap-3 px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[13px]" title={fullName}>
              {fullName}
            </span>
            {isPrivate ? (
              <Badge variant="outline">{t('quibo.shell.onboarding.private', 'Private')}</Badge>
            ) : null}
            {addedKeys.has(`github.com/${fullName}`.toLowerCase()) ? (
              <span className="text-xs text-muted-foreground">
                {t('quibo.shell.onboarding.repositoryAdded', 'Added')}
              </span>
            ) : (
              <Button type="button" size="sm" variant="outline" onClick={() => onAdd(cloneUrl)}>
                {t('quibo.shell.onboarding.addRepository', 'Add')}
                <span className="sr-only">{fullName}</span>
              </Button>
            )}
          </li>
        ))}
        {shown.length === 0 ? (
          <li className="px-3 py-3 text-xs text-muted-foreground">
            {t('quibo.shell.onboarding.noRepositoryMatch', 'No repository matches.')}
          </li>
        ) : null}
      </ul>
      {hasMore ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.onboarding.repositoriesPartial',
            'Only the {{count}} most recently changed repositories are listed. Add another one by its address below.',
            { count: repositories.length }
          )}
        </p>
      ) : null}
    </div>
  )
}

export function QuiboOnboardingCodeStep({
  target,
  computer,
  repos
}: {
  target: RuntimeClientTarget
  computer: string
  /** The repositories already on this computer. */
  repos: readonly Repo[]
}): React.JSX.Element {
  const t = useTranslate()
  const local = target.kind === 'local'
  const signedInHere = useAppStoreKey('preflightStatus', (status) =>
    Boolean(status?.gh.installed && status.gh.authenticated)
  )
  // Orca's own row already says what is missing on this computer.
  const readable = !local || signedInHere
  const [reading, setReading] = useState<{
    target: RuntimeClientTarget
    answer: QuiboGithubRepositories
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [request, setRequest] = useState<AddRepoDialogEntryRequest | null>(null)
  const [adding, setAdding] = useState(false)
  const [mounted, setMounted] = useState(false)
  const openerRef = useRef<HTMLElement | null>(null)
  const answer = readable && reading?.target === target ? reading.answer : null

  useEffect(() => {
    if (local) {
      void appStoreActions.refreshPreflightStatus()
    }
  }, [local])
  useEffect(() => {
    if (!readable) {
      return
    }
    let current = true
    void listQuiboGithubRepositoriesRpc(target).then(
      (next) => current && setReading({ target, answer: next })
    )
    return () => {
      current = false
    }
  }, [target, readable, revision])

  const { originOf } = useQuiboOriginRepositories(repos)
  const addedKeys = useMemo(
    () => new Set(repos.flatMap((repo) => originOf(repo)?.toLowerCase() ?? [])),
    [repos, originOf]
  )
  const hostId = local ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(target.environmentId)
  const openAdd = (cloneUrl?: string): void => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    setRequest(cloneUrl ? { id: Date.now(), kind: 'clone', hostId, cloneUrl } : null)
    setMounted(true)
    setAdding(true)
  }
  const hosted = useMemo<AddRepoDialogHostedController>(
    () => ({
      open: adding,
      onOpenChange: setAdding,
      entryRequest: request,
      defaultHostId: hostId,
      // Added repositories come back through the store; the setup stays open.
      onProjectAdded: () => {},
      onProjectGroupImported: () => true,
      onCloseAutoFocus: (event) => {
        event.preventDefault()
        openerRef.current?.focus()
      }
    }),
    [adding, request, hostId]
  )
  return (
    <div className="flex flex-col gap-4">
      {local ? <GitHubRow compact /> : null}
      {readable ? (
        answer === null ? (
          <DelayedLoadingStatus
            label={t('quibo.shell.onboarding.loadingRepositories', 'Loading repositories…')}
          />
        ) : answer.status === 'ready' ? (
          <RepositoryList answer={answer} addedKeys={addedKeys} onAdd={openAdd} />
        ) : (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border px-4 py-3">
            <p role="status" className="min-w-48 flex-1 text-xs text-muted-foreground">
              {describeUnlisted(answer.status, computer, t)}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setReading(null)
                setRevision((value) => value + 1)
              }}
            >
              {t('quibo.shell.retry', 'Retry')}
            </Button>
          </div>
        )
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="self-start"
        onClick={() => openAdd()}
      >
        <FolderPlus className="size-3.5" />
        {t('quibo.shell.onboarding.addOther', 'Add a folder or another repository…')}
      </Button>
      <p data-testid="quibo-onboarding-repos-here" className="text-xs text-muted-foreground">
        {repos.length > 0
          ? t('quibo.shell.onboarding.reposHere', 'On {{computer}}: {{names}}.', {
              computer,
              names: repos.map(({ displayName }) => displayName).join(', ')
            })
          : t('quibo.shell.onboarding.noReposHere', 'No repositories on {{computer}} yet.', {
              computer
            })}{' '}
        {t(
          'quibo.shell.onboarding.reposScope',
          'Repositories are added to the computer, so its other organisations can use them too. Apps shows the projects that the organisation’s engine lists.'
        )}
      </p>
      {mounted ? (
        <Suspense fallback={null}>
          <HostedAddRepoDialog hosted={hosted} />
        </Suspense>
      ) : null}
    </div>
  )
}
