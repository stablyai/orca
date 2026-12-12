// The installed app's own screens are always on the phone; the page build answers from its bridge.
export function useTerminalInInstalledApp(): boolean {
  return true
}
