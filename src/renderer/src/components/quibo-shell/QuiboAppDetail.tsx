import type React from 'react'
import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { getGitHubWorkItemWorkspaceSeed } from '@/components/task-page/task-page-source-context'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { GitHubWorkItem } from '../../../../shared/github/work-items/work-item-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import { QuiboAgentWaitingBadge } from './QuiboAgentWaitingBadge'
import { pullRequestElement } from './QuiboAppPullRequestRow'
import { QuiboAppPullRequests } from './QuiboAppPullRequests'
import { QuiboAppSecrets } from './QuiboAppSecrets'
import type { QuiboApp } from './quibo-org-apps'
import { needsOwnPullRequests } from './quibo-own-pull-requests-client'
import { formatComputerName } from './QuiboTopBar'
import type { QuiboComputerOption } from './quibo-shell-types'
import type { QuiboSourcedTicket } from './quibo-work-items'
import type { QuiboTicketDrawer } from './use-quibo-ticket-drawer'

const PullRequestPage = lazyWithRetry(() => import('@/components/pull-request-page/page/surface'))

export type QuiboAppActions = {
  /** Null without an organisation. */
  orgName: string | null
  computer: QuiboComputerOption
  tickets: readonly QuiboSourcedTicket[]
  drawer: QuiboTicketDrawer
  onOpenWorkspace: (worktreeId: string) => void
  onAddRepository: () => void
  onNewWorkspace: (repoId: string) => void
}

function useRepoComputerName(repo: Repo | null): string {
  const t = useTranslate()
  const environments = useAppStoreKey('runtimeEnvironments')
  const host = repo && parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime'
    ? formatComputerName(
        environments.find(({ id }) => id === host.environmentId)?.name ?? host.environmentId
      )
    : t('quibo.shell.apps.thisComputer', 'this computer')
}

function startWorkspaceFrom(
  item: GitHubWorkItem,
  source: TaskSourceContext | null,
  repo: Repo
): void {
  if (needsOwnPullRequests(repo)) {
    // Orca would look this number up in the upstream repository, where it is another pull request.
    appStoreActions.openModal('new-workspace-composer', {
      prefilledName: getGitHubWorkItemWorkspaceSeed(item),
      initialRepoId: item.repoId,
      ...(item.branchName ? { initialBaseBranch: `origin/${item.branchName}` } : {}),
      telemetrySource: 'sidebar'
    })
    return
  }
  appStoreActions.openModal('new-workspace-composer', {
    linkedWorkItem: {
      provider: 'github',
      type: item.type,
      number: item.number,
      title: item.title,
      url: item.url,
      repoId: item.repoId
    },
    initialGitHubWorkItem: item,
    taskSourceContext: source,
    prefilledName: getGitHubWorkItemWorkspaceSeed(item),
    initialRepoId: item.repoId,
    telemetrySource: 'sidebar'
  })
}

export function QuiboAppDetail({
  app,
  initialTab,
  onBack,
  ...actions
}: QuiboAppActions & {
  app: QuiboApp
  initialTab: 'pull-requests' | 'secrets'
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { computer, tickets, drawer, onOpenWorkspace } = actions
  const { repo, repoId, worktreeId } = app
  const repoComputer = useRepoComputerName(repo)
  const source = useMemo(() => getTaskPageRepoSourceContext(repo, 'github'), [repo])
  const [reviewing, setReviewing] = useState<GitHubWorkItem | null>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  useEffect(() => backRef.current?.focus(), [])

  const closeReview = (): void => {
    const number = reviewing?.number
    setReviewing(null)
    requestAnimationFrame(() => number && pullRequestElement(number)?.focus())
  }

  return (
    <>
      {reviewing && repo ? (
        <div data-testid="quibo-app-review" className="min-h-0 flex-1 overflow-hidden">
          <Suspense
            fallback={
              <DelayedLoadingStatus
                className="m-5"
                label={t('quibo.shell.apps.pr.loadingDetails', 'Loading details…')}
              />
            }
          >
            <PullRequestPage
              workItem={reviewing}
              repoPath={repo.path}
              repoId={repo.id}
              sourceContext={source}
              initialTab="files"
              backLabel={app.name}
              onUse={(item) => startWorkspaceFrom(item, source, repo)}
              onClose={closeReview}
            />
          </Suspense>
        </div>
      ) : null}
      {/* Stays mounted under the review, so the filter and the open row are kept. */}
      <div
        className={
          reviewing ? 'hidden' : 'min-h-0 flex-1 overflow-y-auto p-5 @container scrollbar-sleek'
        }
      >
        <Button
          ref={backRef}
          data-quibo-app-back
          size="xs"
          variant="ghost"
          className="-ml-2"
          onClick={onBack}
        >
          <ArrowLeft />
          {t('quibo.shell.nav.apps', 'Apps')}
        </Button>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 grow basis-60">
            <h1 className="truncate text-lg font-semibold">{app.name}</h1>
            {app.location ? (
              <p className="font-mono text-xs break-all text-muted-foreground">{app.location}</p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <QuiboAppSessionCounts app={app} />
            {worktreeId ? (
              <Button size="xs" variant="outline" onClick={() => onOpenWorkspace(worktreeId)}>
                {t('quibo.shell.apps.openWorkspace', 'Open workspace')}
              </Button>
            ) : null}
            {repoId ? (
              <Button size="xs" variant="outline" onClick={() => actions.onNewWorkspace(repoId)}>
                {t('quibo.shell.apps.newWorkspace', 'New workspace')}
              </Button>
            ) : null}
          </div>
        </div>
        {repo ? (
          <Tabs defaultValue={initialTab} className="mt-4">
            <TabsList variant="line" size="sm">
              <TabsTrigger value="pull-requests">
                {t('quibo.shell.apps.pr.title', 'Pull requests')}
              </TabsTrigger>
              <TabsTrigger value="secrets">
                {t('quibo.shell.apps.secrets.title', 'Secrets')}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="pull-requests" className="mt-2">
              {isFolderRepo(repo) ? (
                <p className="text-sm text-muted-foreground">
                  {t(
                    'quibo.shell.apps.pr.folder',
                    'This app is a plain folder without Git, so it has no pull requests.'
                  )}
                </p>
              ) : (
                <QuiboAppPullRequests
                  repo={repo}
                  computer={repoComputer}
                  sourceContext={source}
                  tickets={tickets}
                  drawer={drawer}
                  onReview={(item) => {
                    drawer.close()
                    setReviewing(item)
                  }}
                />
              )}
            </TabsContent>
            <TabsContent value="secrets" className="mt-2">
              <QuiboAppSecrets
                key={`${getRepoExecutionHostId(repo)}:${repo.id}`}
                repo={repo}
                orgName={actions.orgName}
                computer={repoComputer}
              />
            </TabsContent>
          </Tabs>
        ) : (
          <div className="mt-5 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            <p className="min-w-0">
              {computer.isAllMachines
                ? t(
                    'quibo.shell.apps.notOnAnyComputer',
                    'This app is not added to Quibo on any computer.'
                  )
                : computer.isLocal
                  ? t(
                      'quibo.shell.apps.notOnThisComputer',
                      'This app is not added to Quibo on this computer.'
                    )
                  : t(
                      'quibo.shell.apps.notOnComputer',
                      'This app is not added to Quibo on {{computer}}.',
                      { computer: formatComputerName(computer.label) }
                    )}{' '}
              {t(
                'quibo.shell.apps.addToSee',
                'Add its repository to see its pull requests and secrets.'
              )}
            </p>
            <Button size="sm" variant="outline" onClick={actions.onAddRepository}>
              {t('quibo.shell.apps.addRepository', 'Add repository')}
            </Button>
          </div>
        )}
      </div>
    </>
  )
}

export function QuiboAppSessionCounts({ app }: { app: QuiboApp }): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {app.liveSessions > 0 ? (
        <span className="shrink-0 text-xs text-status-success">
          {t('quibo.shell.sidebar.liveSessions', '{{count}} live', { count: app.liveSessions })}
        </span>
      ) : null}
      {app.waitingSessions ? <QuiboAgentWaitingBadge count={app.waitingSessions} /> : null}
    </>
  )
}
