import { parseWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  isWindowVisible,
  windowPollSlowdown
} from '@/lib/window-activity/window-visibility-interval'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'
import type { Project } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderMemberCheckout } from '../../../../../shared/project/task-folder/task-folder-types'
import { openHeaderCreateComposer } from '@/lib/workspace/creation/header-create-workspace-target'
import { createGitStatusRefreshScheduler } from '@/components/right-sidebar/source-control/sync/git-status-refresh-scheduler'
import { SLOW_GIT_POLL_BACKOFF } from '@/components/right-sidebar/source-control/sync/use-worktree-git-status-observation'
import { RepositoryStatusList } from './FolderWorkspaceNestedReposSection'

export function OriginalFolderOverview({
  repo,
  project
}: {
  repo: Repo
  project: Project
}): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const members = useMemo(() => {
    const local = new Map(repos.filter(isRepoOnCatalogHost).map((r) => [r.id, r.path]))
    return (
      project.members
        ?.filter((m) => m.kind === 'git')
        .map((m) => ({
          memberId: m.id,
          repoId: m.repoId,
          displayName: m.displayName,
          path: m.repoId
            ? local.get(m.repoId)
            : m.sourceHostId === LOCAL_EXECUTION_HOST_ID
              ? m.sourcePath
              : undefined
        })) ?? []
    )
  }, [project.members, repos])
  const [refresh, setRefresh] = useState(0)
  const [read, setRead] = useState<{
    members: typeof members
    value: MultiRepoWorkspaceStatusSnapshot | string
  } | null>(null)
  const result = read?.members === members ? read.value : null
  useEffect(() => {
    let active = true
    const explicitMembers: TaskFolderMemberCheckout[] = members.flatMap((m) =>
      m.path && !parseWslUncPath(m.path)
        ? [
            {
              memberId: m.memberId,
              displayName: m.displayName,
              kind: 'git',
              sourcePath: m.path,
              checkoutPath: m.path,
              relativePath: m.displayName
            }
          ]
        : []
    )
    const readStatus = (): Promise<void> =>
      window.api.projects
        .getMultiRepoStatus({ workspaceRoot: repo.path, explicitMembers, discoverNested: false })
        .then(
          (snapshot) => {
            if (active) {
              setRead({ members, value: snapshot })
            }
          },
          (error: unknown) => {
            if (active) {
              setRead({ members, value: readIpcErrorDetail(error) ?? String(error) })
            }
          }
        )
    const scheduler = createGitStatusRefreshScheduler(readStatus, {
      safetyIntervalMs: 60_000,
      activityDebounceMs: 125,
      activityMinGapMs: 3000,
      slowTaskBackoff: SLOW_GIT_POLL_BACKOFF,
      // Agents working behind another app must not drive git status in every repository each 3 s.
      activityCadenceScale: () => (windowPollSlowdown() === 1 ? 1 : 20)
    })
    const projectRepoIds = new Set([repo.id, ...members.map((m) => m.path && m.repoId)])
    const refreshWhileVisible = (): void => {
      if (isWindowVisible()) {
        scheduler.signal()
      }
    }
    const refreshAfterCommand = (event: Event): void => {
      if (!(event instanceof CustomEvent)) {
        return
      }
      const detail: TerminalCommandFinishedEventDetail | undefined = event.detail
      if (detail && projectRepoIds.has(getRepoIdFromWorktreeId(detail.worktreeId))) {
        refreshWhileVisible()
      }
    }
    scheduler.refreshNow()
    window.addEventListener('focus', refreshWhileVisible)
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, refreshAfterCommand)
    return () => {
      active = false
      scheduler.dispose()
      window.removeEventListener('focus', refreshWhileVisible)
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, refreshAfterCommand)
    }
  }, [repo.id, repo.path, members, refresh])
  const snapshot = typeof result === 'string' ? null : result
  const loaded = new Set(snapshot?.repositories.map((r) => r.memberId))
  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 border-b p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[13px] font-semibold">
            {t('sourceControl.multiRepo.projectOverview', 'Original checkouts')}
          </h3>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t('sourceControl.multiRepo.refresh', 'Refresh repositories')}
            disabled={result === null}
            onClick={() => {
              setRead(null)
              setRefresh((n) => n + 1)
            }}
          >
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'sourceControl.multiRepo.projectHint',
            'Read-only view. Create a workspace to work on separate branches.'
          )}
        </p>
        <Button
          size="xs"
          className="w-full"
          {...keepPaneFocusPressProps}
          onClick={() => openHeaderCreateComposer(repo, { pinHost: true, hostLocalized: true })}
        >
          <Plus className="size-3.5" />
          {t('sourceControl.multiRepo.createWorkspace', 'Create workspace')}
        </Button>
      </div>
      <div className="worktree-sidebar-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto py-2 pl-2">
        {typeof result === 'string' ? (
          <p role="alert" className="wrap-anywhere text-xs text-destructive">
            {result}
          </p>
        ) : snapshot ? (
          <>
            {members
              .filter((m) => !loaded.has(m.memberId))
              .map((m) => (
                <p key={m.memberId} className="wrap-anywhere text-xs text-destructive">
                  {t('sourceControl.multiRepo.missingMember', '{{name}} is unavailable', {
                    name: m.displayName
                  })}
                </p>
              ))}
            {snapshot.repositories.length > 0 && <RepositoryStatusList snapshot={snapshot} />}
          </>
        ) : (
          <p
            role="status"
            className="text-xs text-muted-foreground animate-in fade-in fill-mode-backwards delay-200 motion-reduce:animate-none"
          >
            {t('sourceControl.multiRepo.loadingOverview', 'Checking repositories…')}
          </p>
        )}
      </div>
    </div>
  )
}
