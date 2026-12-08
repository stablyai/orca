import { loadWindowsTerminalCapabilities } from '../capabilities/windows-terminal-capabilities'

/**
 * wsl.exe refused `distro` as not registered. Main asks the registry and forgets the distro only
 * when it confirms; then the shared capability answer re-reads the list, so the next terminal is
 * refused up front. Runs only after the refusal, so a healthy spawn never pays for it.
 */
export async function confirmUnregisteredWslDistro(distro: string): Promise<boolean> {
  const gone = await window.api.wsl.confirmUnregisteredDistro(distro).catch(() => false)
  if (gone) {
    await loadWindowsTerminalCapabilities({ force: true })
  }
  return gone
}
