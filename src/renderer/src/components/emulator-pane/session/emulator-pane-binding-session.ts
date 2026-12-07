import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { isEmulatorPaneOwnedHere } from '@/lib/simulator/runtime/emulator-pane-ownership'
import {
  shutdownEmulatorPaneBindingIfClosed,
  shutdownManagedSimulatorIfNoPane
} from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'

/** Why an extra pane can't stream here, or null. Pane bindings live in this computer's emulator
 *  host; a paired server's or SSH workspace keeps one session per workspace, so an extra pane
 *  there would drive the primary pane's device. */
export function emulatorPaneUnsupportedReason(
  worktreeId: string,
  pane: string | undefined
): string | null {
  if (!pane) {
    return null
  }
  let local = false
  try {
    local = isEmulatorPaneOwnedHere(useAppStore.getState(), worktreeId)
  } catch {}
  return local
    ? null
    : translate(
        'auto.components.emulator.pane.session.paneBindingLocalOnly',
        'Extra emulator panes work only for workspaces on this computer. Use the first emulator pane.'
      )
}

/** An attach that finished after its pane unmounted stops what it started once the pane is gone. */
export async function cleanupAttachAfterUnmount(
  worktreeId: string,
  tabId: string | undefined,
  pane: string | undefined
): Promise<void> {
  await (pane
    ? shutdownEmulatorPaneBindingIfClosed(worktreeId, pane)
    : shutdownManagedSimulatorIfNoPane(worktreeId, tabId))
}
