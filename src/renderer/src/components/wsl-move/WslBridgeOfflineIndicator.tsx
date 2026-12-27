import React from 'react'
import { Unplug } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { openWslHostsSetting } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import type { WslBridgeOfflineProject } from './OfflineWslProject'
import { useWslBridgeOfflineStep } from './use-wsl-bridge-offline-step'
import { useWslBridgeOfflineActions } from './wsl-bridge-offline-actions'
import {
  refreshWslBridgeDistroRegistry,
  useWslBridgeDistroRegistryWatch
} from './wsl-bridge-distro-registry'
import {
  handleRepoHeaderActionPointerDown,
  stopNestedWorktreeCardBubble,
  stopRepoHeaderKeyboardToggle
} from '@/components/sidebar/worktree-list/rows/header-event-guards'

export function wslBridgeOfflineTitle(
  { distro, drive }: Pick<WslBridgeOfflineProject, 'distro' | 'drive'>,
  t: Translate
): string {
  return drive
    ? t('wslMove.offline.driveTitle', 'Offline: opened through {{distro}}', { distro })
    : t('wslMove.offline.title', 'Offline: opened from Windows in {{distro}}', { distro })
}

/**
 * The offline project's menu around `children` as its trigger: the one step that brings it back
 * (see `WslBridgeOfflineNextStep`), and always Remove. Every step but Restart also names the way
 * back to Windows: WSL hosts off, then restart. It reads the WSL registry (never wsl.exe), so it
 * never starts the distro.
 */
export function WslBridgeOfflineMenu({
  project,
  align = 'start',
  children
}: {
  project: WslBridgeOfflineProject
  align?: 'start' | 'end'
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { step, why, moveStatus } = useWslBridgeOfflineStep(project)
  const actions = useWslBridgeOfflineActions(step, project)
  useWslBridgeDistroRegistryWatch()
  return (
    <DropdownMenu onOpenChange={(open) => open && void refreshWslBridgeDistroRegistry()}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="max-w-72"
        // React bubbles through the portal, and a card around the mark would open its workspace.
        onClick={stopNestedWorktreeCardBubble}
        onPointerDown={stopNestedWorktreeCardBubble}
        onDoubleClick={stopNestedWorktreeCardBubble}
        onKeyDown={stopNestedWorktreeCardBubble}
      >
        <DropdownMenuLabel>
          <div className="flex flex-col gap-1">
            <div className="font-medium">{wslBridgeOfflineTitle(project, t)}</div>
            <div className="text-xs font-normal text-muted-foreground">{why}</div>
            {moveStatus ? (
              <div className="line-clamp-6 text-xs font-normal wrap-anywhere text-muted-foreground">
                {moveStatus}
              </div>
            ) : null}
            {step !== 'restart' ? (
              <div className="text-xs font-normal text-muted-foreground">
                {t(
                  'wslMove.offline.wayBack',
                  'To open WSL projects from Windows for now, turn off WSL hosts in Settings, then restart Orca.'
                )}
              </div>
            ) : null}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.id}
            disabled={action.disabled}
            onSelect={() => void action.run()}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
        {step !== 'restart' ? (
          <DropdownMenuItem onSelect={openWslHostsSetting}>
            {t('wslMove.offline.openSettings', 'Open WSL hosts settings')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onSelect={project.onRemove}>
          {t('wslMove.offline.remove', 'Remove from Orca…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A leftover bridge project (a repo, or a folder group's workspaces) once the bridge is offline: no
 * terminals, agents, Git or files here. On its header, or on a card with no project header above.
 */
export function WslBridgeOfflineIndicator(project: WslBridgeOfflineProject): React.JSX.Element {
  const t = useTranslate()
  return (
    <WslBridgeOfflineMenu project={project}>
      <button
        type="button"
        data-repo-header-action=""
        data-repo-wsl-bridge-offline=""
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground"
        aria-label={wslBridgeOfflineTitle(project, t)}
        onKeyDown={stopRepoHeaderKeyboardToggle}
        onPointerDown={handleRepoHeaderActionPointerDown}
        onClick={(event) => event.stopPropagation()}
      >
        <Unplug className="size-3.5" aria-hidden="true" />
      </button>
    </WslBridgeOfflineMenu>
  )
}
