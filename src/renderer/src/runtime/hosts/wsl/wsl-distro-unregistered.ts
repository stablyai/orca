import { loadWindowsTerminalCapabilities } from '../capabilities/windows-terminal-capabilities'

/**
 * wsl.exe refused `distro` as not registered: main drops it from its lifetime list, then the shared
 * capability answer re-reads that list, so the next terminal resolves as needing repair. Runs only
 * after the refusal, so a healthy spawn never pays for it.
 */
export async function forgetUnregisteredWslDistro(distro: string): Promise<void> {
  await window.api.wsl.forgetUnregisteredDistro(distro).catch(() => undefined)
  await loadWindowsTerminalCapabilities({ force: true })
}
