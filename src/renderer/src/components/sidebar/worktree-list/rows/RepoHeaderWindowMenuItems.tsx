import React from 'react'
import { ArrowUpRight, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { describeRendererWindowClaim } from '@/lib/workspace/ownership/describe-window-claim'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  type ProjectWindowClaim
} from '../../../../../../shared/window-ownership/window-claims'
import type { WindowMoveDestinationsResult } from '../../../../../../shared/window-ownership/window-ownership-contracts'
import {
  claimWindowItem,
  currentWindowKey,
  focusWindowByKey,
  getWindowMoveDestinations,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'

export type ResolvedProjectWindowEntry = {
  readonly hostId: ExecutionHostId
  readonly repoId: string
  readonly claim: ProjectWindowClaim
  readonly resolved: WindowMoveDestinationsResult
}

export function getProjectHeaderWindowEntries(
  repo: Repo,
  hostRepos?: ReadonlyMap<string, Repo>
): readonly ResolvedProjectWindowEntry[] {
  const candidates: readonly Repo[] =
    hostRepos && hostRepos.size > 1 ? [...hostRepos.values()] : [repo]
  const entries: ResolvedProjectWindowEntry[] = []
  for (const hostRepo of candidates) {
    const hostId = getRepoExecutionHostId(hostRepo)
    const claim: ProjectWindowClaim = { kind: 'project', hostId, repoId: hostRepo.id }
    const resolved = getWindowMoveDestinations(claim, {
      describeClaim: (candidate) => describeRendererWindowClaim(candidate, useAppStore.getState())
    })
    if (resolved) {
      entries.push({ hostId, repoId: hostRepo.id, claim, resolved })
    }
  }
  return entries
}

function useHostLabelResolver(): (hostId: ExecutionHostId) => string {
  const t = useTranslate()
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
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
  resolvedEntries
}: {
  resolvedEntries: readonly ResolvedProjectWindowEntry[] | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const resolveHostLabel = useHostLabelResolver()

  if (!resolvedEntries || resolvedEntries.length === 0) {
    return null
  }

  const actionable = resolvedEntries.filter(
    ({ resolved }) =>
      resolved.canOpenInNewWindow ||
      resolved.currentOwnerWindowKey !== MAIN_WINDOW_KEY ||
      resolved.destinations.length > 0
  )
  if (actionable.length === 0) {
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

  if (actionable.length === 1) {
    const { claim, resolved } = actionable[0]
    const ownerKey = resolved.currentOwnerWindowKey
    const showShowWindow = ownerKey !== MAIN_WINDOW_KEY && ownerKey !== thisWindowKey
    const releaseDestination = resolved.destinations.find(
      (destination) => destination.action === 'release'
    )
    if (!showShowWindow && !resolved.canOpenInNewWindow && !releaseDestination) {
      return null
    }
    return (
      <>
        <DropdownMenuSeparator />
        {showShowWindow ? (
          <DropdownMenuItem onSelect={() => focusProjectWindow(ownerKey)}>
            <ArrowUpRight className="size-3.5" />
            {t('sidebar.windowMenu.showWindow', 'Show Window')}
          </DropdownMenuItem>
        ) : null}
        {resolved.canOpenInNewWindow ? (
          <DropdownMenuItem onSelect={() => openProjectWindow(claim)}>
            <SquareArrowOutUpRight className="size-3.5" />
            {t('sidebar.windowMenu.openProjectInNewWindow', 'Open Project in New Window')}
          </DropdownMenuItem>
        ) : null}
        {releaseDestination ? (
          <DropdownMenuItem onSelect={() => moveProjectBack(releaseDestination.releaseWindowKey)}>
            <LogIn className="size-3.5 rotate-180" />
            {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
          </DropdownMenuItem>
        ) : null}
      </>
    )
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('sidebar.windowMenu.openProjectInNewWindow', 'Open Project in New Window')}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {actionable.map(({ hostId, repoId, claim, resolved }) => {
            const ownerKey = resolved.currentOwnerWindowKey
            const hostLabel = resolveHostLabel(hostId)
            const releaseDestination = resolved.destinations.find(
              (destination) => destination.action === 'release'
            )
            const keyBase = `${hostId}:${repoId}`
            if (ownerKey !== MAIN_WINDOW_KEY) {
              return (
                <React.Fragment key={keyBase}>
                  {ownerKey !== thisWindowKey ? (
                    <DropdownMenuItem onSelect={() => focusProjectWindow(ownerKey)}>
                      <ArrowUpRight className="size-3.5" />
                      <span className="max-w-48 truncate">
                        {t('sidebar.windowMenu.showHostWindow', '{{host}} (Show Window)', {
                          host: hostLabel
                        })}
                      </span>
                    </DropdownMenuItem>
                  ) : null}
                  {releaseDestination ? (
                    <DropdownMenuItem
                      onSelect={() => moveProjectBack(releaseDestination.releaseWindowKey)}
                    >
                      <LogIn className="size-3.5 rotate-180" />
                      <span className="max-w-48 truncate">
                        {t(
                          'sidebar.windowMenu.moveHostBackToMain',
                          '{{host}} (Move Back to Main)',
                          {
                            host: hostLabel
                          }
                        )}
                      </span>
                    </DropdownMenuItem>
                  ) : null}
                </React.Fragment>
              )
            }
            if (!resolved.canOpenInNewWindow) {
              return null
            }
            return (
              <DropdownMenuItem key={keyBase} onSelect={() => openProjectWindow(claim)}>
                <SquareArrowOutUpRight className="size-3.5" />
                <span className="max-w-48 truncate">{hostLabel}</span>
              </DropdownMenuItem>
            )
          })}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  )
}
