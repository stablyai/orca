import type { KeybindingOverrides } from '#shared/keybindings/types'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import {
  clearPtyWindowHolder,
  movePtyToWindow,
  type MainHeldPtyInputSegment
} from '../../ipc/pty/delivery/pty-window-holder'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey } from '../app-window-registry'
import { ownerWindow } from '../app-window-routing'
import { setWorkspaceOwnerWindowResolver } from '../workspace-window-owner'
import { installWindowTitleStatusSync } from '../window-title-status'
import { createDesktopWindowHost } from './desktop-window-host'
import { createInProcessDesktopWindowOwnershipCore } from './desktop-window-ownership-core'
import { installDesktopWindowRehydrationLifecycle } from './desktop-window-rehydration-lifecycle'

export type DesktopWindowOwnershipAdapterDeps = {
  readonly runtime: OrcaRuntimeService
  readonly nativeSettings: NativeSettingsProjection | null
  readonly isQuitting: () => boolean
  readonly onQuitAborted?: () => void
  readonly getKeybindings?: () => KeybindingOverrides | undefined
}

export type DesktopWindowOwnershipAdapter = {
  dispose(): void
}

export function installDesktopWindowOwnershipAdapter(
  deps: DesktopWindowOwnershipAdapterDeps
): DesktopWindowOwnershipAdapter {
  const { runtime, nativeSettings, isQuitting, onQuitAborted, getKeybindings } = deps
  const { windowOwnership } = runtime.parts.window

  const movePtyToOwnerKey = (
    ptyId: string,
    targetWindowKey: string,
    heldInput?: readonly MainHeldPtyInputSegment[]
  ): boolean => {
    const opts = heldInput && heldInput.length > 0 ? { heldInput } : undefined
    if (targetWindowKey === MAIN_WINDOW_KEY) {
      const mainEntry = appWindowByKey(MAIN_WINDOW_KEY)
      return mainEntry
        ? movePtyToWindow(ptyId, mainEntry.window, opts)
        : movePtyToWindow(ptyId, null, { ...opts, allowUnheldFallback: true })
    }
    const targetEntry = appWindowByKey(targetWindowKey)
    return targetEntry ? movePtyToWindow(ptyId, targetEntry.window, opts) : false
  }

  const core = createInProcessDesktopWindowOwnershipCore({
    runtime,
    movePtyToOwnerKey
  })
  const host = createDesktopWindowHost({
    core,
    nativeSettings,
    isQuitting,
    onQuitAborted,
    getKeybindings
  })

  windowOwnership.setPorts({
    windows: host.windows,
    persistence: host.persistence,
    ptys: {
      movePtyToWindow: (ptyId, targetWindowKey, heldInput) =>
        movePtyToOwnerKey(ptyId, targetWindowKey, heldInput),
      bindPtyToWindow: (ptyId, ownerWindowKey) => {
        // Route main rebinds through movePtyToWindow too so prior secondary holders detach cleanly.
        movePtyToOwnerKey(ptyId, ownerWindowKey)
      },
      clearPtyHolder: (ptyId) => {
        clearPtyWindowHolder(ptyId)
      }
    }
  })

  // Wire the reveal-routing resolver; WindowOwnershipReader is wired once at runtime creation.
  // A bound PTY in a split workspace reveals in the window drawing its tab.
  setWorkspaceOwnerWindowResolver((worktreeId, ptyId) => {
    const ptyOwner = ptyId ? windowOwnership.groups.ownerOfPty(ptyId) : undefined
    return ptyOwner
      ? appWindowByKey(ptyOwner)
      : ownerWindow(runtime.parts.catalog.resolveWorkspaceIdentity(worktreeId))
  })

  const unsubscribeOwnershipState = windowOwnership.onStateChanged(() => {
    scheduleRebuildAppMenu()
  })
  const unsubscribeBotsWritten = runtime.parts.bots.onBotsWritten(() => {
    if (windowOwnership.hasSecondaryClaims()) {
      scheduleRebuildAppMenu()
    }
  })
  const rehydrationLifecycle = installDesktopWindowRehydrationLifecycle(
    windowOwnership.runtimeRehydration
  )
  const windowTitleStatus = installWindowTitleStatusSync(runtime)
  scheduleRebuildAppMenu()

  return {
    dispose: () => {
      windowTitleStatus.dispose()
      rehydrationLifecycle.dispose()
      unsubscribeBotsWritten()
      unsubscribeOwnershipState()
      setWorkspaceOwnerWindowResolver(null)
      host.dispose()
    }
  }
}
