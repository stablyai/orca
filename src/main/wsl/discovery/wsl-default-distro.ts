/**
 * The distro `wsl.exe` with no `-d` lands in, named once for a user act and everyone gating inside
 * it, so a one-off registry miss can't make the act and a gate disagree on which distro it is.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  getDefaultWslDistro,
  getWslDistroCatalogRevision,
  listWslDistrosAsync,
  rememberWslDefaultDistro
} from './distro-catalog'
import { readLxssRegistry } from './wsl-distro-registry-id'

/** WSL couldn't say which distro is the default (registry and `wsl --list` both failed). */
export const UNRESOLVED_WSL_DEFAULT = Symbol('unresolved WSL default distro')
export type WslDefaultDistro = string | null | typeof UNRESOLVED_WSL_DEFAULT

// Short: a `--set-default` counts within seconds, and checks in a burst share one reg.exe.
export const WSL_DEFAULT_DISTRO_TTL_MS = 5_000

let cached: { value: WslDefaultDistro; at: number; revision: number } | null = null
let inFlight: Promise<WslDefaultDistro> | null = null
const pinned = new AsyncLocalStorage<{ value: WslDefaultDistro; active: boolean }>()

async function readRegistryDefault(): Promise<{ distro: string | null } | 'unreadable'> {
  try {
    const lxss = await readLxssRegistry()
    if (!lxss) {
      return 'unreadable'
    }
    const { registrations, defaultId } = lxss
    if (registrations.length === 0) {
      // No distro registered: wsl.exe has nothing to start.
      return { distro: null }
    }
    const match = registrations.find(({ id }) => id === defaultId)
    return match ? { distro: match.distro } : 'unreadable'
  } catch {
    return 'unreadable'
  }
}

async function readDefault(): Promise<WslDefaultDistro> {
  const revision = getWslDistroCatalogRevision()
  const registry = await readRegistryDefault()
  let value: WslDefaultDistro
  if (revision !== getWslDistroCatalogRevision()) {
    // Never extend the TTL of an answer discarded by a concurrent catalog change.
    return getDefaultWslDistro({ cachedOnly: true }) ?? UNRESOLVED_WSL_DEFAULT
  }
  if (registry !== 'unreadable') {
    rememberWslDefaultDistro(registry.distro)
    value = registry.distro
  } else {
    // When the registry is blocked, the list must still confirm there are installed distros.
    const listed = await listWslDistrosAsync().catch(() => [])
    const distro = listed.length ? getDefaultWslDistro({ cachedOnly: true }) : null
    value = distro ?? UNRESOLVED_WSL_DEFAULT
  }
  // Capture the revision alongside the answer, before a later removal can supersede it.
  cached = { value, at: performance.now(), revision: getWslDistroCatalogRevision() }
  return value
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
  inFlight ??= readDefault().finally(() => {
    inFlight = null
  })
  return inFlight
}

/** A read joined mid-flight can predate the event that requested a refresh. */
export async function refreshWslDefaultDistro(): Promise<'fresh' | 'joined' | 'invalidated'> {
  const joined = !!inFlight
  const revision = getWslDistroCatalogRevision()
  const value = await resolveWslDefaultDistro({ refresh: true })
  if (
    value === UNRESOLVED_WSL_DEFAULT ||
    revision !== getWslDistroCatalogRevision() ||
    cached?.revision !== revision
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
