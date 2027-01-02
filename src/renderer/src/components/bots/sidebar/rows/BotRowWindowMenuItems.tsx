import React from 'react'
import { AppWindow, FolderOpen, LogIn, SquareArrowOutUpRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import { WindowDestinationLabel } from '@/components/window-ownership/WindowDestinationLabel'
import { useTranslate } from '@/i18n/use-translate'
import { describeRendererWindowClaim } from '@/lib/workspace/ownership/describe-window-claim'
import {
  canMoveBetweenWindows,
  claimWindowItem,
  claimWindowItems,
  currentWindowKey,
  executeWindowMoveDestination,
  getWindowMoveDestinations,
  routeWorkspaceSelectionToOwner,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { formatBotClaimRefusal } from '@/runtime/window-ownership/window-ownership-toast-labels'
import { useAppStore } from '@/store'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceWindowClaim,
  type BotWindowClaim
} from '#shared/window-ownership/window-claims'
import type { WindowMoveDestination } from '#shared/window-ownership/window-ownership-contracts'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

/** Window actions for a bot or group chat row, driven by the shared destination planner. */
export function BotRowWindowMenuItems({
  bot,
  home,
  windowKey,
  offline
}: {
  bot: Pick<Bot, 'id' | 'hostId' | 'projectId'>
  home: FolderWorkspace
  windowKey: string | null
  offline: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  if (!canMoveBetweenWindows()) {
    return null
  }

  const claim: BotWindowClaim = {
    kind: 'bot',
    hostId: bot.hostId,
    homeWorkspaceKey: folderWorkspaceKey(home.id),
    botId: bot.id
  }
  const resolved = getWindowMoveDestinations(claim, {
    snapshot,
    available: !offline,
    allowReleaseWhenUnavailable: true,
    describeClaim: (candidate) => describeRendererWindowClaim(candidate, useAppStore.getState(), t)
  })
  if (!resolved) {
    return null
  }

  const thisWindowKey = currentWindowKey()
  const ownerKey = windowKey ?? resolved.currentOwnerWindowKey
  const showShowWindow = ownerKey !== thisWindowKey
  const canOpenInNewWindow = resolved.canOpenInNewWindow
  const mainReleaseDestination =
    resolved.destinations.find(
      (destination) => destination.action === 'release' && destination.windowKey === MAIN_WINDOW_KEY
    ) ?? null
  const otherDestinations = resolved.destinations.filter(
    (destination) => destination.windowKey !== MAIN_WINDOW_KEY
  )

  if (
    !showShowWindow &&
    !canOpenInNewWindow &&
    !mainReleaseDestination &&
    otherDestinations.length === 0
  ) {
    return null
  }

  const handleShowWindow = (): void => {
    routeWorkspaceSelectionToOwner(claim.homeWorkspaceKey, bot.hostId)
  }

  const handleOpenInNewWindow = (workspaces?: WorkspaceWindowClaim[]): void => {
    void claimWindowItem(claim, 'new-window', { sourceWindowKey: ownerKey })
      .then(async (result) => {
        if (result.ok && workspaces?.length) {
          // Project windows cannot hold bots. Add the current workspaces to the bot window instead.
          const moved = await claimWindowItems(
            workspaces,
            { windowKey: result.windowKey },
            {
              sourceWindowKey: MAIN_WINDOW_KEY,
              select: false
            }
          ).catch(() => null)
          if (!moved?.ok) {
            toast.error(
              t(
                'bots.windowMenu.projectMoveFailed',
                'The bot opened, but its project workspaces could not move.'
              )
            )
          }
          return
        }
        if (!result.ok && (result.code !== 'commit_failed' || thisWindowKey !== ownerKey)) {
          toast.error(formatBotClaimRefusal(result.code, t))
        }
      })
      .catch((error: unknown) => {
        toast.error(
          error instanceof Error
            ? error.message
            : t('bots.windowMenu.failed', 'Could not open bot in a new window.')
        )
      })
  }

  const handleMoveToDestination = (destination: WindowMoveDestination): void => {
    const fallback =
      destination.windowKey === MAIN_WINDOW_KEY
        ? t('bots.windowMenu.moveBackFailed', 'Could not move bot back to main window.')
        : t('tabWindow.failed', 'Could not move to that window.')
    void executeWindowMoveDestination(claim, destination, ownerKey)
      .then((result) => {
        if (!result.ok && (result.code !== 'commit_failed' || thisWindowKey !== ownerKey)) {
          toast.error(
            result.code === 'busy' || result.code === 'item_not_found'
              ? formatBotClaimRefusal(result.code, t)
              : fallback
          )
        }
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : fallback)
      })
  }

  return (
    <>
      {showShowWindow ? (
        <ContextMenuItem onSelect={handleShowWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.windowMenu.showWindow', 'Show Window')}
        </ContextMenuItem>
      ) : null}
      {canOpenInNewWindow ? (
        <ContextMenuItem disabled={offline} onSelect={() => handleOpenInNewWindow()}>
          <SquareArrowOutUpRight className="size-3.5" />
          {t('sidebar.windowMenu.openInNewWindow', 'Open in New Window')}
        </ContextMenuItem>
      ) : null}
      {canOpenInNewWindow &&
      !offline &&
      bot.projectId &&
      ownerKey === MAIN_WINDOW_KEY &&
      thisWindowKey === MAIN_WINDOW_KEY ? (
        <OpenWithProjectWorkspaces
          claim={claim}
          projectId={bot.projectId}
          onOpen={handleOpenInNewWindow}
        />
      ) : null}
      {mainReleaseDestination ? (
        <ContextMenuItem onSelect={() => handleMoveToDestination(mainReleaseDestination)}>
          <LogIn className="size-3.5 rotate-180" />
          {t('sidebar.windowMenu.moveBackToMainWindow', 'Move to Main Window')}
        </ContextMenuItem>
      ) : null}
      {otherDestinations.length > 0 ? (
        <ContextMenuSub>
          <ContextMenuSubTrigger
            disabled={otherDestinations.every((destination) => destination.disabled)}
          >
            <AppWindow className="size-3.5" />
            {t('sidebar.windowMenu.moveToWindow', 'Move to Window')}
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {otherDestinations.map((destination) => (
              <ContextMenuItem
                key={`${destination.action}:${destination.windowKey}`}
                disabled={destination.disabled}
                onSelect={() => handleMoveToDestination(destination)}
              >
                <WindowDestinationLabel destination={destination} />
              </ContextMenuItem>
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
      ) : null}
      <ContextMenuSeparator />
    </>
  )
}

function OpenWithProjectWorkspaces({
  claim,
  projectId,
  onOpen
}: {
  claim: BotWindowClaim
  projectId: string
  onOpen: (workspaces: WorkspaceWindowClaim[]) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const snapshot = useWindowOwnershipSnapshot()
  const catalog = useAppStoreFields(
    ['projects', 'projectHostSetups', 'repos', 'worktreesByRepo'],
    (state) => state
  )
  const project = catalog.projects.find((entry) => entry.id === projectId)
  if (!project) {
    return null
  }
  const ids = new Set(project.sourceRepoIds)
  for (const member of project.members ?? []) {
    if (member.repoId) {
      ids.add(member.repoId)
    }
  }
  for (const setup of catalog.projectHostSetups) {
    if (setup.projectId === projectId && setup.hostId === claim.hostId) {
      ids.add(setup.repoId)
    }
  }
  const byRepo = selectWorktreesByRepo(catalog)
  const workspaces: WorkspaceWindowClaim[] = []
  for (const repo of catalog.repos) {
    if (!ids.has(repo.id) || getRepoExecutionHostId(repo) !== claim.hostId) {
      continue
    }
    for (const row of byRepo[repo.id] ?? []) {
      if (
        row.isArchived ||
        getWorktreeExecutionHostId(row, repo) !== claim.hostId ||
        snapshot.ownerByWorkspace[workspaceIdentityOf(claim.hostId, row.id)]
      ) {
        continue
      }
      workspaces.push({
        kind: 'workspace',
        hostId: claim.hostId,
        workspaceKey: row.id,
        ...(row.instanceId ? { instanceId: row.instanceId } : {})
      })
    }
  }
  if (!workspaces.length) {
    return null
  }
  return (
    <ContextMenuItem onSelect={() => onOpen(workspaces)}>
      <FolderOpen className="size-3.5" />
      {t('bots.windowMenu.openWithProject', 'Open with Project Workspaces')}
    </ContextMenuItem>
  )
}
