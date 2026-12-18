/**
 * The distro `wsl.exe` with no `-d` lands in, named once for a user act and everyone gating inside
 * it, so a one-off registry miss can't make the act and a gate disagree on which distro it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  getWslDistroCatalogRevision,
  readListedWslDefault,
  rememberWslDefaultDistro
} from './distro-catalog'
import { registeredUserWslDistros } from './wsl-registered-distro-fallback'
import { isWslDistroForgotten } from './wsl-forgotten-distros'
import { readLxssRegistry } from './wsl-distro-registry-id'

/** WSL couldn't say which distro is the default (registry and `wsl --list` both failed). */
export const UNRESOLVED_WSL_DEFAULT = Symbol('unresolved WSL default distro')
export type WslDefaultDistro = string | null | typeof UNRESOLVED_WSL_DEFAULT

// Short: a `--set-default` counts within seconds, and checks in a burst share one reg.exe.
export const WSL_DEFAULT_DISTRO_TTL_MS = 5_000

type DefaultRead = {
  value: WslDefaultDistro
  source: 'registry' | 'list' | 'cache'
  at: number
  revision: number
}

let cached: DefaultRead | null = null
let inFlight: Promise<DefaultRead> | null = null
const pinned = new AsyncLocalStorage<{ value: WslDefaultDistro; active: boolean }>()

async function readDefault(refreshList: boolean): Promise<DefaultRead> {
  const revision = getWslDistroCatalogRevision()
  const registry = await readLxssRegistry().catch(() => null)
  if (revision !== getWslDistroCatalogRevision()) {
    // The filtered user default cannot identify the distro a bare wsl.exe would boot.
    return { value: UNRESOLVED_WSL_DEFAULT, source: 'cache', at: performance.now(), revision }
  }
  const match = registry?.registrations.find(({ id }) => id === registry.defaultId)
  if (registry && (match || !registry.registrations.length)) {
    // A bare wsl.exe can launch Docker, but user-facing defaults must never select it.
    const user = registeredUserWslDistros(registry).find((name) => !isWslDistroForgotten(name))
    rememberWslDefaultDistro(user ?? null)
    cached = { value: match?.distro ?? null, source: 'registry', at: performance.now(), revision }
  } else {
    const listed = await readListedWslDefault(refreshList)
    cached = {
      value: listed.launchDefault ?? UNRESOLVED_WSL_DEFAULT,
      source: listed.fresh ? 'list' : 'cache',
      at: performance.now(),
      revision: listed.revision
    }
  }
  return cached
}

function probeDefault(refreshList: boolean): Promise<DefaultRead> {
  return (inFlight ??= readDefault(refreshList).finally(() => {
    inFlight = null
  }))
}

/** The default distro: the act's pinned answer inside one, else a short-lived shared read. */
export async function resolveWslDefaultDistro(options?: {
  refresh?: boolean
}): Promise<WslDefaultDistro> {
  const pin = pinned.getStore()
  if (pin?.active) {
    return pin.value
  }
  if (process.platform !== 'win32') {
    return null
  }
  // A changed distro list (an import, unregister or set-default seen by a list read) invalidates.
  if (
    !options?.refresh &&
    !inFlight &&
    cached &&
    performance.now() - cached.at < WSL_DEFAULT_DISTRO_TTL_MS &&
    cached.revision === getWslDistroCatalogRevision()
  ) {
    return cached.value
  }
  const read = await probeDefault(true)
  return read.revision === getWslDistroCatalogRevision() ? read.value : UNRESOLVED_WSL_DEFAULT
}

/** A read joined mid-flight can predate the event that requested a refresh. */
export async function refreshWslDefaultDistro(
  refreshList = false
): Promise<'fresh' | 'joined' | 'invalidated'> {
  if (process.platform !== 'win32') {
    return 'invalidated'
  }
  const joined = !!inFlight
  const read = await probeDefault(refreshList)
  if (
    read !== cached ||
    read.source === 'cache' ||
    read.value === UNRESOLVED_WSL_DEFAULT ||
    read.revision !== getWslDistroCatalogRevision()
  ) {
    return 'invalidated'
  }
  return joined ? 'joined' : 'fresh'
}

/** Runs `act` with the default pinned to `value`, so every gate inside names the same distro. */
export async function runWithWslDefaultDistro<T>(
  value: WslDefaultDistro,
  act: () => Promise<T>
): Promise<T> {
  const pin: { value: WslDefaultDistro; active: boolean } = { value, active: true }
  try {
    return await pinned.run(pin, act)
  } finally {
    // Timers or listeners the act left behind read the default fresh.
    pin.active = false
  }
}
