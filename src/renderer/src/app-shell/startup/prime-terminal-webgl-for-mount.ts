import { useAppStore } from '@/store/index'

/** Kick off @xterm/addon-webgl loading in the background once a terminal surface is demanded. */
export function primeTerminalWebglIfEnabled(): void {
  if (useAppStore.getState()?.settings?.terminalGpuAcceleration === 'off') {
    return
  }
  void import('@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader')
    .then(({ primeTerminalWebglAddon }) => primeTerminalWebglAddon())
    .catch(() => {})
}
