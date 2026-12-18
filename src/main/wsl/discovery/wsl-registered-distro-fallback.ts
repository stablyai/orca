// Some WSL 3 hosts exit 0 with nothing on a redirected `wsl.exe --list` (#35509), which reads as "no distros".
import { listRunningWslDistrosViaConsole } from './wsl-console-running-distros'
import { filterUserWslDistros } from './wsl-distro-list-output'
import { readLxssRegistry, type LxssRegistry } from './wsl-distro-registry-id'

/** Registered user distros, default first as `wsl --list` orders them; empty when the registry is unreadable. */
export function registeredUserWslDistros(lxss: LxssRegistry | null): string[] {
  if (!lxss) {
    return []
  }
  const { registrations, defaultId } = lxss
  const ordered = [
    ...registrations.filter(({ id }) => id === defaultId),
    ...registrations.filter(({ id }) => id !== defaultId)
  ]
  return filterUserWslDistros(ordered.map(({ distro }) => distro))
}

// wsl.exe listed nothing while Lxss holds distros: this host loses its redirected list output.
let listOutputLost = false

/** The listed distros, or when wsl.exe listed none, the registered ones. */
export async function listedOrRegisteredWslDistros(listed: string[]) {
  if (listed.length > 0) {
    return { distros: listed, launchDefault: listed[0] }
  }
  const registry = await readLxssRegistry().catch(() => null)
  const distros = registeredUserWslDistros(registry)
  listOutputLost ||= distros.length > 0
  const launchDefault = registry?.registrations.find(({ id }) => id === registry.defaultId)?.distro
  return { distros, launchDefault: launchDefault ?? null }
}

/** For sync callers, which may not spawn on main: hands any registered distros to `found` later. */
export function readRegisteredWslDistrosLater(
  found: (distros: string[], launchDefault: string | null) => void
): void {
  void listedOrRegisteredWslDistros([]).then(({ distros, launchDefault }) => {
    if (distros.length > 0) {
      found(distros, launchDefault)
    }
  })
}

/** Whether an empty `wsl --list` on this host may be lost output rather than an empty answer. */
export function isWslListOutputLost(): boolean {
  return listOutputLost
}

/** Running distros after an empty redirected list: none, unless this host loses output; then ask a console. */
export function runningWhenListedNone(
  registered: readonly string[],
  timeoutMs: number
): Promise<string[]> {
  return listOutputLost
    ? listRunningWslDistrosViaConsole(registered, timeoutMs)
    : Promise.resolve([])
}

export function resetWslListOutputLost(): void {
  listOutputLost = false
}
