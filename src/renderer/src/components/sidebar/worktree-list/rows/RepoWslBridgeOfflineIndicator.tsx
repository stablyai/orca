import React from 'react'
import { toast } from 'sonner'
import { Unplug } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isWslHostsSettingOn } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslSetVersion2Command } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { useWslHostsAcceptNewWork } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { moveWslBridgeDistro } from '@/components/wsl-move/wsl-bridge-move-distro'
import {
  refreshWslBridgeDistroRegistry,
  useWslBridgeDistroRegistry
} from '@/components/wsl-move/wsl-bridge-distro-registry'
import { wslBridgeOfflineNextStep } from '@/components/wsl-move/wsl-bridge-offline'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'

/**
 * A leftover bridge project once the bridge is offline: no terminals, agents, Git or files here.
 * The menu offers the step that brings it back (convert WSL 1, turn WSL hosts on, or Move) and
 * Remove. Opening it reads the WSL registry (never wsl.exe), so it never starts the distro.
 */
export function RepoWslBridgeOfflineIndicator({
  repo,
  distro
}: {
  repo: Repo
  distro: string
}): React.JSX.Element {
  const t = useTranslate()
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const settingOn = useAppStore((s) => isWslHostsSettingOn(s.settings))
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const step = wslBridgeOfflineNextStep({ distro, registry, settingOn, acceptsNewWork })
  const title = t('wslMove.offline.title', 'Offline: opened from Windows in {{distro}}', {
    distro
  })
  const hint =
    step === 'convert'
      ? t(
          'wslMove.offline.wsl1',
          '{{distro}} uses WSL 1, which can’t run an Orca host. Convert it with {{command}}, then move this project to its host, or remove it from Orca.',
          { distro, command: wslSetVersion2Command(distro) }
        )
      : t(
          'wslMove.offline.why',
          'Orca no longer opens WSL projects from Windows. Move this project to the {{distro}} host to keep using it, or remove it from Orca. Your files stay where they are.',
          { distro }
        )
  const remove = (): void =>
    useAppStore.getState().openModal('confirm-remove-folder', {
      repoId: repo.id,
      displayName: repo.displayName,
      hostId: getRepoExecutionHostId(repo)
    })
  return (
    <DropdownMenu onOpenChange={(open) => open && void refreshWslBridgeDistroRegistry()}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-repo-header-action=""
          data-repo-wsl-bridge-offline=""
          className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground"
          aria-label={title}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
          onClick={(event) => event.stopPropagation()}
        >
          <Unplug className="size-3.5" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-w-72">
        <DropdownMenuLabel>
          <div className="flex flex-col gap-1">
            <div className="font-medium">{title}</div>
            <div className="text-xs font-normal text-muted-foreground">{hint}</div>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {step === 'convert' ? (
          <>
            <DropdownMenuItem
              onSelect={() =>
                void window.api.ui
                  .writeClipboardText(wslSetVersion2Command(distro))
                  .then(() => toast.success(t('wslMove.removalNotice.copied', 'Command copied')))
              }
            >
              {t('wslMove.offline.copyCommand', 'Copy {{command}}', {
                command: wslSetVersion2Command(distro)
              })}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void refreshWslBridgeDistroRegistry({ fresh: true })}>
              {t('wslMove.removalNotice.checkAgain', 'Check again')}
            </DropdownMenuItem>
          </>
        ) : step === 'turn-on' ? (
          <DropdownMenuItem
            onSelect={() =>
              void useAppStore.getState().updateSettings({ experimentalWslHosts: true })
            }
          >
            {t('wslMove.removalNotice.turnOn', 'Turn on WSL hosts')}
          </DropdownMenuItem>
        ) : step === 'move' ? (
          <DropdownMenuItem
            onSelect={() => void moveWslBridgeDistro(distro, { kind: 'repo', id: repo.id })}
          >
            {t('wslMove.offline.move', 'Move to {{distro}} host…', { distro })}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onSelect={remove}>
          {t('wslMove.offline.remove', 'Remove from Orca…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
