import type { EmulatorEndedSession } from '../../emulator/emulator-bridge-types'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import type { EmulatorTabSplit } from '../../../shared/emulator/emulator-tab-contracts'
import {
  sendEmulatorRendererFallback,
  type RuntimeEmulatorCommandHost
} from './runtime-emulator-command-host'

// A pane hears only its own Shut down; a CLI shutdown or kill must tell it too.
export function notifyEmulatorSessionEnded(
  host: RuntimeEmulatorCommandHost,
  { deviceUdid, worktreeIds }: EmulatorEndedSession,
  deviceStopped: boolean
): void {
  for (const worktreeId of worktreeIds) {
    if (!host.notifyEmulatorSessionEnded?.(worktreeId, deviceUdid, deviceStopped)) {
      sendEmulatorRendererFallback(host, 'emulator:session-ended', {
        worktreeId,
        deviceUdid,
        deviceStopped
      })
    }
  }
}

// Match browser pane focus: never navigate to a different workspace.
export function notifyEmulatorPaneFocus(
  host: RuntimeEmulatorCommandHost,
  worktreeId: string
): void {
  if (!host.notifyEmulatorPaneFocus?.(worktreeId)) {
    sendEmulatorRendererFallback(host, 'emulator:pane-focus', { worktreeId })
  }
}

export function notifyEmulatorAutoAttach(
  host: RuntimeEmulatorCommandHost,
  worktreeId: string,
  info: EmulatorSessionInfo,
  openTab = true,
  split?: EmulatorTabSplit
): void {
  const handled =
    openTab && !split
      ? host.notifyEmulatorAutoAttach?.(worktreeId, info)
      : host.notifyEmulatorAutoAttach?.(worktreeId, info, openTab, split)
  if (!handled) {
    sendEmulatorRendererFallback(host, 'ui:emulatorAutoAttach', {
      worktreeId,
      info,
      ...(openTab ? {} : { openTab }),
      ...(split ? { split } : {})
    })
  }
}
