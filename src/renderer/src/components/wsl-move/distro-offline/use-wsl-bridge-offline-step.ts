import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useMoveBackDestinationLabel } from '@/app-shell/chrome/window-move-back-action'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { useWslHostsAcceptNewWork } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { isWslHostsSettingOn } from '#shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import { useWslBridgeDistroRegistry } from '../wsl-bridge-distro-registry'
import { wslBridgeOfflineNextStep, type WslBridgeOfflineNextStep } from './wsl-bridge-offline'
import type { WslBridgeOfflineProject } from './OfflineWslProject'
import { useWslMoveDialogStore } from '../wsl-move-dialog-store'
import { wslMoveOfflineStatus } from '../move-status/wsl-move-offline-status'
import {
  useWslMoveOrchestratorStatus,
  wslMoveOrchestratorDistroKey,
  wslMoveOrchestratorRecordFor
} from '../move-status/wsl-move-orchestrator-status'

type WslBridgeOfflineStepState = {
  step: WslBridgeOfflineNextStep
  /** The project's own words for that step. */
  why: string
  /** What the distro's move is waiting on, or why it failed. */
  moveStatus: string | null
}

/** The one source of an offline project's next step: header and card marks, strip and workspace menu. */
export function useWslBridgeOfflineStep(
  project: Pick<WslBridgeOfflineProject, 'distro' | 'cannotMove' | 'drive' | 'why'>
): WslBridgeOfflineStepState {
  const t = useTranslate()
  const { distro, cannotMove, drive } = project
  const key = wslMoveOrchestratorDistroKey(distro)
  const registry = useWslBridgeDistroRegistry((s) => s.registry)
  const registryChecked = useWslBridgeDistroRegistry((s) => s.checked)
  const settingOn = useAppStoreKey('settings', (settings) => isWslHostsSettingOn(settings))
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const removalPending = useAppStoreKey('wslHostStatuses', (statuses) =>
    Object.values(statuses).some(
      (status) =>
        status.removalPending === true && wslMoveOrchestratorDistroKey(status.distro) === key
    )
  )
  const record = useWslMoveOrchestratorStatus((s) =>
    wslMoveOrchestratorRecordFor(s.records, distro)
  )
  const dialogRuns = useWslMoveDialogStore(
    ({ dialog }) =>
      dialog.stage === 'running' && wslMoveOrchestratorDistroKey(dialog.distro) === key
  )
  const next = wslBridgeOfflineNextStep({
    distro,
    drive: !!drive,
    registry,
    registryChecked,
    settingOn,
    acceptsNewWork,
    cannotMove,
    removalPending,
    moving: dialogRuns || record?.state.kind === 'moving'
  })
  const moveBackLabel = useMoveBackDestinationLabel()
  const step = next === 'drivePath' && !drive?.drivePath ? 'noDrivePath' : next
  return {
    step,
    why: wslBridgeOfflineWhy(step, project, moveBackLabel, t),
    moveStatus: step === 'move' ? wslMoveOfflineStatus(record, t) : null
  }
}

function wslBridgeOfflineWhy(
  step: WslBridgeOfflineNextStep,
  { distro, why }: Pick<WslBridgeOfflineProject, 'distro' | 'why'>,
  moveBackLabel: string,
  t: ReturnType<typeof useTranslate>
): string {
  if ((step === 'move' || step === 'cannotMove') && isSecondaryAppWindow()) {
    return t(
      'wslMove.offline.mainWindowWhy',
      'Orca no longer opens WSL projects from Windows, and moves to the {{distro}} host start in the main window. Choose “{{action}}” first. Your files stay where they are.',
      { distro, action: moveBackLabel }
    )
  }
  switch (step) {
    case 'notInstalled':
      return t(
        'wslMove.offline.notInstalledWhy',
        'WSL no longer lists {{distro}} as installed, so Orca can’t open projects in it. If you install it again under the same name, choose Check again. Otherwise, you can remove this from Orca.',
        { distro }
      )
    case 'checking':
      return t(
        'wslMove.offline.noLongerOpens',
        'Orca no longer opens WSL projects from Windows. Your files stay where they are.'
      )
    case 'moving':
      return t(
        'wslMove.refusal.alreadyRunning',
        'A move into {{distro}} is already running. Wait for it to finish, then try again.',
        { distro }
      )
    case 'finishRemoval':
      return t(
        'wslMove.offline.finishRemoval',
        'Orca couldn’t finish removing the {{distro}} host. Remove it again in WSL hosts settings, then move this project.',
        { distro }
      )
    case 'move':
    case 'cannotMove':
    case 'convert':
    case 'drivePath':
    case 'noDrivePath':
    case 'restart':
    case 'none':
      return why(step)
  }
}
