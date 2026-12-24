import type { AntigravityAccountTarget } from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'

/** Adds a trimmed distro unless a case-insensitive equal pin is already present. */
export function addPinnedDistro(pins: Set<string>, distro: string | null | undefined): void {
  const trimmed = distro?.trim()
  if (trimmed && ![...pins].some((existing) => existing.toLowerCase() === trimmed.toLowerCase())) {
    pins.add(trimmed)
  }
}

export function addPinnedDistros(
  pins: Set<string>,
  singular: string | null | undefined,
  plural: readonly string[] | undefined
): void {
  addPinnedDistro(pins, singular)
  plural?.forEach((distro) => addPinnedDistro(pins, distro))
}

export function collectPinnedDistros(
  singular: string | null | undefined,
  plural: readonly string[] | undefined
): Set<string> {
  const pins = new Set<string>()
  addPinnedDistros(pins, singular, plural)
  return pins
}

export function hasPinnedDistro(pins: Set<string>, distro: string): boolean {
  const key = distro.trim().toLowerCase()
  return [...pins].some((existing) => existing.toLowerCase() === key)
}

export function unionPinnedDistros(...sets: Iterable<string>[]): Set<string> {
  const pins = new Set<string>()
  for (const set of sets) {
    for (const distro of set) {
      addPinnedDistro(pins, distro)
    }
  }
  return pins
}

export function pinnedDistrosExcept(pins: Set<string>, except: Set<string>): string[] {
  return [...pins].filter((pin) => !hasPinnedDistro(except, pin))
}

/** Invalidation a replaced flight's joiners still own, carried into the replacement reread. */
export function carriedJoinerOptions(joiner: {
  invalidateWslOnList: boolean
  invalidateWslDistrosOnList: Iterable<string>
  dropWslOnList: boolean
}): { invalidateWslCache?: boolean; invalidateWslDistros?: string[]; dropWslCache?: boolean } {
  const pins = [...joiner.invalidateWslDistrosOnList]
  return {
    ...(joiner.invalidateWslOnList ? { invalidateWslCache: true } : {}),
    ...(joiner.invalidateWslOnList && pins.length > 0 ? { invalidateWslDistros: pins } : {}),
    ...(!joiner.invalidateWslOnList && joiner.dropWslOnList ? { dropWslCache: true } : {})
  }
}

/** A WSL target's concrete distro: its own trimmed distro, else the captured fallback. */
export function attemptedDistroForTarget(
  target: AntigravityAccountTarget,
  fallbackDistro: string | null | undefined
): string | undefined {
  return target.runtime === 'wsl'
    ? target.wslDistro?.trim() || fallbackDistro?.trim() || undefined
    : undefined
}
