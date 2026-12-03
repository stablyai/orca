import React from 'react'
import { AppWindow, ArrowLeft, ArrowUpRight, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { projectGroupIdFromRepoId } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  type ProjectWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import {
  claimWindowItem,
  currentWindowKey,
  focusWindowByKey,
  ownerWindowKeyOfProject,
  releaseWindowItem,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'

function useHostLabelResolver(): (hostId: ExecutionHostId) => string {
  const t = useTranslate()
  const sshTargetLabels = useAppStore((s) => s.sshTargetLabels)
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  return (hostId: ExecutionHostId): string => {
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      return t('sidebar.windowMenu.thisComputer', 'This computer')
    }
    const parsed = parseExecutionHostId(hostId)
    if (parsed?.kind === 'ssh') {
      return sshTargetLabels.get(parsed.targetId)?.trim() || parsed.targetId
    }
    if (parsed?.kind === 'runtime') {
      const env = runtimeEnvironments.find((entry) => entry.id === parsed.environmentId)
      return env?.name?.trim() || parsed.environmentId
    }
    return hostId
  }
}

export function RepoHeaderWindowMenuItems({
  repo,
  hostRepos
}: {
  repo: Repo
  hostRepos?: ReadonlyMap<string, Repo>
}): React.JSX.Element | null {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const resolveHostLabel = useHostLabelResolver()

  if (projectGroupIdFromRepoId(repo.id) !== null) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const openProjectWindow = (claim: ProjectWindowClaim): void => {
    void claimWindowItem(claim, 'new-window')
      .then((result) => {
        if (!result.ok) {
          toast.error(
            t('sidebar.windowMenu.projectOpenFailed', 'Could not open project in a new window.')
          )
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('sidebar.windowMenu.projectOpenFailed', 'Could not open project in a new window.')
        )
      })
  }

  const focusProjectWindow = (windowKey: string): void => {
    void focusWindowByKey(windowKey).catch((error: unknown) => {
      console.warn('[ownership] Focus project window failed:', error)
    })
  }

  const moveProjectBack = (windowKey: string): void => {
    void releaseWindowItem(windowKey).catch((error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : t('sidebar.windowMenu.moveBackFailed', 'Could not move project back to main window.')
      )
    })
  }

  const hostEntries: { hostId: ExecutionHostId; hostRepo: Repo }[] =
    hostRepos && hostRepos.size > 1
      ? [...hostRepos.values()]
          .filter((entry) => projectGroupIdFromRepoId(entry.id) === null)
          .map((hostRepo) => ({ hostId: getRepoExecutionHostId(hostRepo), hostRepo }))
      : [{ hostId: getRepoExecutionHostId(repo), hostRepo: repo }]

  if (hostEntries.length === 0) {
    return null
  }

  if (hostEntries.length === 1) {
    const { hostId, hostRepo } = hostEntries[0]
    const claim: ProjectWindowClaim = { kind: 'project', hostId, repoId: hostRepo.id }
    const ownerKey = ownerWindowKeyOfProject(hostId, hostRepo.id, snapshot)
    const isPoppedOut = ownerKey !== MAIN_WINDOW_KEY
    return (
      <>
        <DropdownMenuSeparator />
        {isPoppedOut ? (
          <>
            {ownerKey !== thisWindowKey ? (
              <DropdownMenuItem onSelect={() => focusProjectWindow(ownerKey)}>
                <ArrowUpRight className="size-3.5" />
                {t('sidebar.windowMenu.showWindow', 'Show Window')}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onSelect={() => moveProjectBack(ownerKey)}>
              <ArrowLeft className="size-3.5" />
              {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem onSelect={() => openProjectWindow(claim)}>
            <ExternalLink className="size-3.5" />
            {t('sidebar.windowMenu.openProjectInNewWindow', 'Open Project in New Window')}
          </DropdownMenuItem>
        )}
      </>
    )
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.openProjectInNewWindow', 'Open Project in New Window')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {hostEntries.map(({ hostId, hostRepo }) => {
            const ownerKey = ownerWindowKeyOfProject(hostId, hostRepo.id, snapshot)
            const hostLabel = resolveHostLabel(hostId)
            const claim: ProjectWindowClaim = { kind: 'project', hostId, repoId: hostRepo.id }
            return (
              <DropdownMenuItem
                key={`${hostId}:${hostRepo.id}`}
                onSelect={() => {
                  if (ownerKey !== MAIN_WINDOW_KEY) {
                    focusProjectWindow(ownerKey)
                  } else {
                    openProjectWindow(claim)
                  }
                }}
              >
                <span className="max-w-48 truncate">
                  {ownerKey !== MAIN_WINDOW_KEY
                    ? t('sidebar.windowMenu.showHostWindow', '{{host}} (Show Window)', {
                        host: hostLabel
                      })
                    : hostLabel}
                </span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}
