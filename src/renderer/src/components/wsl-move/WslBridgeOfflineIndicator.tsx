import React from 'react'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { restartOrcaFromUi } from '@/lib/app-restart/restart-orca-from-ui'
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
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostsSettingOn } from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { wslSetVersion2Command } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslMoveRowRef } from '../../../../shared/wsl-move/wsl-move-driver-types'
import {
  openWslHostsSetting,
  useWslHostsAcceptNewWork
} from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { moveWslBridgeDistro } from '@/components/wsl-move/wsl-bridge-move-distro'
import {
  refreshWslBridgeDistroRegistry,
  useWslBridgeDistroRegistry
} from '@/components/wsl-move/wsl-bridge-distro-registry'
import { wslMoveSeeWhyNotLabel } from '@/components/wsl-move/wsl-move-scope-refusal-copy'
import { wslMoveOfflineStatus } from '@/components/wsl-move/wsl-move-offline-status'
import {
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorRecordFor
} from '@/components/wsl-move/wsl-move-orchestrator-status'
import {
  wslBridgeOfflineNextStep,
  type WslBridgeOfflineNextStep
} from '@/components/wsl-move/wsl-bridge-offline'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from '@/components/sidebar/worktree-list/rows/header-event-guards'

/**
 * A leftover bridge project (a repo, or a folder group's workspaces) once the bridge is offline: no
 * terminals, agents, Git or files here. The menu always offers Remove, plus the step that brings it
 * back: convert WSL 1, Move, or a restart once WSL hosts went off mid-run. A Windows drive seen
 * through WSL (`drive`) offers its drive path instead of Move. While moves are paused it offers no step. Every other step also names the way back to Windows: WSL hosts off, then restart.
 * The text comes from `why`, the header's own wording for that same step. Opening the menu re-reads
 * the WSL registry (never wsl.exe), so it never starts the distro. `only` preselects the move.
 */
export function WslBridgeOfflineIndicator({
  distro,
  why,
  only,
  cannotMove,
  drive,
  onRemove
}: {
  distro: string
  why: (step: WslBridgeOfflineNextStep) => string
  only: () => WslMoveRowRef | readonly WslMoveRowRef[]
  /** The move would refuse it as it is. */
  cannotMove?: boolean
  /** A Windows drive seen through WSL; `drivePath` null when it has none Orca can open. */
  drive?: { drivePath: string | null; onConvert: () => void } | null
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const settingOn = useAppStoreKey('settings', (settings) => isWslHostsSettingOn(settings))
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const next = wslBridgeOfflineNextStep({
    distro,
    drive: !!drive,
    registry,
    settingOn,
    acceptsNewWork,
    cannotMove
  })
  const step = next === 'drivePath' && !drive?.drivePath ? 'noDrivePath' : next
  const title = drive
    ? t('wslMove.offline.driveTitle', 'Offline: opened through {{distro}}', { distro })
    : t('wslMove.offline.title', 'Offline: opened from Windows in {{distro}}', { distro })
  const hint = why(step)
  const record = useWslMoveOrchestratorStatus((s) =>
    wslMoveOrchestratorRecordFor(s.records, distro)
  )
  const moveStatus = step === 'move' ? wslMoveOfflineStatus(record, t) : null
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
        {step === 'convert' ? (
          <>
            <DropdownMenuItem
              onSelect={() =>
                void copyClipboardText({
                  text: wslSetVersion2Command(distro),
                  failureMessage: t('browser.grabToast.copyFailed', "Couldn't copy"),
                  successMessage: t('wslMove.removalNotice.copied', 'Command copied')
                })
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
        ) : step === 'restart' ? (
          <DropdownMenuItem onSelect={() => restartOrcaFromUi(t)}>
            {t('wslMove.offline.restart', 'Restart Orca')}
          </DropdownMenuItem>
        ) : step === 'move' || step === 'cannotMove' ? (
          <DropdownMenuItem onSelect={() => void moveWslBridgeDistro(distro, only())}>
            {step === 'move'
              ? t('wslMove.offline.move', 'Move to {{distro}} host…', { distro })
              : wslMoveSeeWhyNotLabel(t)}
          </DropdownMenuItem>
        ) : step === 'drivePath' && drive?.drivePath ? (
          <DropdownMenuItem onSelect={drive.onConvert}>
            {t('wslMove.offline.openOnDrive', 'Open at {{drivePath}}…', {
              drivePath: drive.drivePath
            })}
          </DropdownMenuItem>
        ) : null}
        {step !== 'restart' ? (
          <DropdownMenuItem onSelect={openWslHostsSetting}>
            {t('wslMove.offline.openSettings', 'Open WSL hosts settings')}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem variant="destructive" onSelect={onRemove}>
          {t('wslMove.offline.remove', 'Remove from Orca…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
