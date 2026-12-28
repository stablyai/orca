import { posix, win32 as pathWin32 } from 'node:path'
import type { CodexManagedAccount } from '#shared/agent-accounts/managed-account-types'
import {
  foldWslUncPathCaseInsensitiveParts,
  parseWslUncPath,
  toWindowsWslUncPath
} from '#shared/file-access/wsl-paths'
import { wslHookLaunchRevision } from '../../../agent-hooks/installation/agent-hook-launch-state'
import { getWslManagedHomeIdentity } from '../../../codex-accounts/runtime-home/wsl/wsl-managed-accounts'

type ManagedHome = { runtimeHomePath: string; revision: number }
const managedHomesByDistro = new Map<string, Map<string, ManagedHome>>()

function distroKey(distro: string): string {
  return distro.trim().toLowerCase()
}

export function isAbsolutePosixPathWithoutDotSegments(value: string): boolean {
  const segments = value.split('/').slice(1)
  return (
    value.startsWith('/') &&
    !value.startsWith('//') &&
    !value.includes('\\') &&
    segments.every((segment) => segment && segment !== '.' && segment !== '..')
  )
}

function isOrcaManagedWslCodexHome(linuxHomePath: string): boolean {
  const segments = linuxHomePath.split('/').filter(Boolean)
  const orcaIndex = segments.findIndex(
    (segment, index) =>
      segment === 'orca' && segments[index - 1] === 'share' && segments[index - 2] === '.local'
  )
  if (orcaIndex === -1) {
    return false
  }
  const tail = segments.slice(orcaIndex + 1)
  return (
    (tail.length === 2 && tail[0] === 'codex-runtime-home' && tail[1] === 'home') ||
    (tail.length === 3 && tail[0] === 'codex-accounts' && Boolean(tail[1]) && tail[2] === 'home')
  )
}

function linuxHomeForRuntimePath(runtimeHomePath: string, distro: string): string | null {
  const wsl = parseWslUncPath(runtimeHomePath)
  if (wsl) {
    return wsl.distro.toLowerCase() === distroKey(distro) ? wsl.linuxPath : null
  }
  const drive = runtimeHomePath.match(/^([A-Za-z]):[/\\](.*)$/)
  return drive ? `/mnt/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, '/')}` : null
}

export function recordManagedWslCodexHome(distro: string, runtimeHomePath: string): void {
  const normalizedDistro = distro.trim()
  const linuxHomePath = linuxHomeForRuntimePath(runtimeHomePath, normalizedDistro)
  if (
    !normalizedDistro ||
    /[\\/\r\n]/.test(normalizedDistro) ||
    !linuxHomePath ||
    !isAbsolutePosixPathWithoutDotSegments(linuxHomePath) ||
    !isOrcaManagedWslCodexHome(linuxHomePath)
  ) {
    return
  }
  const homes =
    managedHomesByDistro.get(distroKey(normalizedDistro)) ?? new Map<string, ManagedHome>()
  homes.set(linuxHomePath, { runtimeHomePath, revision: wslHookLaunchRevision('codex') })
  managedHomesByDistro.set(distroKey(normalizedDistro), homes)
}

export function clearManagedWslCodexHomes(): void {
  managedHomesByDistro.clear()
}

/** A fork may select another account, but only the guest and host settings supply write paths. */
export function resolvePinnedWslCodexHome(
  pin: string | null,
  distro: string,
  guestHome: string | undefined,
  accounts: readonly CodexManagedAccount[] | undefined
): string | null {
  if (!guestHome) {
    return null
  }
  const system = posix.join(guestHome, '.codex')
  if (pin === null || pin === system) {
    return toWindowsWslUncPath(system, distro)
  }
  if (!isAbsolutePosixPathWithoutDotSegments(pin)) {
    return null
  }
  for (const account of accounts ?? []) {
    const home = getWslManagedHomeIdentity(account)
    if (home?.linuxHomePath === pin && distroKey(home.distro) === distroKey(distro)) {
      return toWindowsWslUncPath(home.linuxHomePath, distro)
    }
  }
  return null
}

// Older plain shells also ran preflight. Only a Codex terminal can register a home for it.
export function resolveManagedWslCodexHome(distro: string, linuxHomePath: string): string | null {
  const home = managedHomesByDistro.get(distroKey(distro))?.get(linuxHomePath)
  return home?.revision === wslHookLaunchRevision('codex') ? home.runtimeHomePath : null
}

export function wslRuntimeHomePathsEqual(left: string | undefined, right: string): boolean {
  if (!left) {
    return false
  }
  const leftWsl = foldWslUncPathCaseInsensitiveParts(left)
  const rightWsl = foldWslUncPathCaseInsensitiveParts(right)
  if (leftWsl || rightWsl) {
    return leftWsl !== null && leftWsl === rightWsl
  }
  return pathWin32.normalize(left).toLowerCase() === pathWin32.normalize(right).toLowerCase()
}
