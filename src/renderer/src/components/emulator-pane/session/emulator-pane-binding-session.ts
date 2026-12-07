import {
  shutdownEmulatorPaneBindingIfClosed,
  shutdownManagedSimulatorIfNoPane
} from '@/lib/simulator/tabs/simulator-pane-shutdown-scheduler'

/** An extra pane's device survives its remount (a move between groups); main still binds it. */
const deviceByPaneBinding = new Map<string, string>()

export function rememberedPaneDevice(pane: string | undefined): string | undefined {
  return pane ? deviceByPaneBinding.get(pane) : undefined
}

export function rememberPaneDevice(pane: string | undefined, device: string | null): void {
  if (!pane) {
    return
  }
  if (device) {
    deviceByPaneBinding.set(pane, device)
  } else {
    deviceByPaneBinding.delete(pane)
  }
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
