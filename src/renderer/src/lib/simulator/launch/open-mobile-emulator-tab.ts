import { readLocalRuntimeCapabilitiesOrUnknown } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { EMULATOR_OPENING_PREFERENCES_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { supportsEmulatorOpeningPreferences } from './emulator-opening-preferences-capability'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { translate } from '@/i18n/i18n'
import { emulatorErrorText } from './emulator-error-copy'
import { ensureSimulatorTab, getSimulatorTabForWorktree } from '../tabs/ensure-simulator-tab'
import {
  beginManualSimulatorLaunch,
  clearSimulatorDeviceChoice,
  dispatchManualSimulatorLaunchFailed,
  dispatchManualSimulatorLaunchStarted,
  finishManualSimulatorLaunch,
  isManualSimulatorLaunchPending,
  rememberPrelaunchedSimulatorSession,
  requestSimulatorDeviceChoice
} from './simulator-launch-coordination'
import {
  cancelPendingSimulatorPaneShutdown,
  shutdownManagedSimulatorIfNoPane
} from '../tabs/simulator-pane-shutdown-scheduler'
import { assertClientCreationActionAvailable } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { emulatorRuntimeTarget } from '../runtime/emulator-runtime-target'
import { attachEmulatorOnRuntime } from '../runtime/emulator-runtime-attach'
import type { EmulatorStreamInfo } from '@/components/emulator-pane/session/emulator-pane-types'

type OpenMobileEmulatorTabOptions = {
  targetGroupId?: string
  placement?: 'activeGroup' | 'rightSplit'
  /** Ask which device to start; nothing boots until one is picked. */
  chooseDevice?: boolean
}

type EmulatorAttachResult = {
  attached?: boolean
  info?: EmulatorStreamInfo
}

function dispatchPrelaunchedSession(worktreeId: string, info: EmulatorStreamInfo): void {
  if (typeof window === 'undefined') {
    return
  }
  window.setTimeout(() => {
    window.dispatchEvent(
      new CustomEvent('orca:emulator-auto-attach', {
        detail: { worktreeId, info }
      })
    )
  }, 0)
}

function getLaunchErrorMessage(error: unknown): string {
  return emulatorErrorText(
    error,
    translate(
      'auto.lib.open.mobile.emulator.tab.bf4f2a8a72',
      'Could not start the emulator. Check iOS or Android emulator setup and try another device.'
    )
  )
}

export async function openMobileEmulatorTab(
  worktreeId: string,
  options: OpenMobileEmulatorTabOptions = {}
): Promise<string | null> {
  const store = useAppStore.getState()
  assertClientCreationActionAvailable(store, worktreeId, 'mobile-emulator')
  if (store.settings?.mobileEmulatorEnabled === false) {
    return null
  }
  let target: RuntimeClientTarget
  try {
    target = emulatorRuntimeTarget(worktreeId)
  } catch (error) {
    // Callers fire and forget, so the person hears why nothing opened.
    toast.error(getLaunchErrorMessage(error))
    return null
  }
  const executionHostId = getRuntimeTargetHostId(target)
  // Builds before this one stamped a server workspace's simulator tab with this desktop.
  const existingTab =
    getSimulatorTabForWorktree(worktreeId, executionHostId) ??
    (target.kind === 'environment'
      ? getSimulatorTabForWorktree(worktreeId, LOCAL_EXECUTION_HOST_ID)
      : null)
  if (existingTab) {
    return existingTab.id
  }
  const targetGroupId =
    options.targetGroupId ??
    store.activeGroupIdByWorktree[worktreeId] ??
    store.groupsByWorktree[worktreeId]?.[0]?.id
  if (!targetGroupId) {
    return null
  }

  cancelPendingSimulatorPaneShutdown(worktreeId)
  if (options.chooseDevice) {
    requestSimulatorDeviceChoice(worktreeId)
    return ensureSimulatorTab(worktreeId, {
      placement: options.placement ?? 'rightSplit',
      targetGroupId,
      surfacePane: true,
      executionHostId
    })
  }
  // An earlier request whose tab never opened must not turn this launch into a question.
  clearSimulatorDeviceChoice(worktreeId)
  const capabilities = target.kind === 'local' ? readLocalRuntimeCapabilitiesOrUnknown() : null
  if (
    capabilities?.includes(EMULATOR_OPENING_PREFERENCES_CAPABILITY) ||
    (capabilities === null && (await supportsEmulatorOpeningPreferences(target)))
  ) {
    return ensureSimulatorTab(worktreeId, {
      placement: options.placement ?? 'rightSplit',
      targetGroupId,
      surfacePane: true,
      executionHostId
    })
  }
  const alreadyLaunching = isManualSimulatorLaunchPending(worktreeId)
  if (alreadyLaunching) {
    return ensureSimulatorTab(worktreeId, {
      placement: options.placement ?? 'rightSplit',
      targetGroupId,
      surfacePane: true,
      executionHostId
    })
  }
  beginManualSimulatorLaunch(worktreeId)
  try {
    // Own the guard through create/attach; release on every error/early return so retries remain possible.
    const tabId = ensureSimulatorTab(worktreeId, {
      placement: options.placement ?? 'rightSplit',
      targetGroupId,
      surfacePane: true,
      executionHostId
    })
    if (!tabId) {
      return null
    }
    dispatchManualSimulatorLaunchStarted(worktreeId)
    try {
      // Keep the pane inert during serve-sim startup; expose its stream only after attach confirms readiness.
      const result = await attachEmulatorOnRuntime<EmulatorAttachResult>(
        worktreeId,
        { focus: false },
        target
      )
      if (!result.attached || !result.info) {
        throw new Error(
          translate(
            'auto.components.emulator.pane.manualLaunchFailed',
            'Could not start the emulator.'
          )
        )
      }
      // If users close during startup, clean the managed session once attach registers it.
      if (await shutdownManagedSimulatorIfNoPane(worktreeId, tabId)) {
        return tabId
      }

      rememberPrelaunchedSimulatorSession(worktreeId, result.info)
      dispatchPrelaunchedSession(worktreeId, result.info)
      return tabId
    } catch (error) {
      const message = getLaunchErrorMessage(error)
      toast.error(message)
      dispatchManualSimulatorLaunchFailed(worktreeId, message)
      return tabId
    }
  } finally {
    finishManualSimulatorLaunch(worktreeId)
  }
}
