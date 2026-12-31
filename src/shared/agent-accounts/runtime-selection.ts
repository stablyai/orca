export function accountDistroKey(distro: string | null | undefined): string {
  return distro?.trim().toLowerCase() || '__default__'
}

type AccountSelection = { kind: 'selected'; accountId: string | null } | { kind: 'conflict' }

/** Exact saved spelling wins; ambiguous aliases are distinct from System default. */
export function resolveRuntimeSelection(
  selection: { host: string | null; wsl: Record<string, string | null> },
  target: { runtime: 'host' | 'wsl'; wslDistro: string | null }
): AccountSelection {
  const distro = target.wslDistro?.trim() || null
  if (target.runtime === 'host') {
    return { kind: 'selected', accountId: selection.host }
  }
  if (distro) {
    if (Object.hasOwn(selection.wsl, distro)) {
      return { kind: 'selected', accountId: selection.wsl[distro] ?? null }
    }
    const ids = new Set(
      Object.entries(selection.wsl)
        .filter(([key]) => accountDistroKey(key) === accountDistroKey(distro))
        .map(([, id]) => id)
    )
    return ids.size > 1
      ? { kind: 'conflict' }
      : { kind: 'selected', accountId: ids.values().next().value ?? null }
  }
  const ids = new Set(Object.values(selection.wsl).filter(Boolean))
  const defaultId = selection.wsl.__default__
  return defaultId || ids.size <= 1
    ? { kind: 'selected', accountId: defaultId ?? ids.values().next().value ?? null }
    : { kind: 'conflict' }
}

export function selectWslAccount(
  saved: Record<string, string | null>,
  distro: string | null,
  accountId: string | null
) {
  const key = accountDistroKey(distro)
  const matches = Object.keys(saved).filter((name) => accountDistroKey(name) === key)
  // Retain saved spelling for older clients; an explicit switch reconciles existing aliases.
  const wsl = { ...saved }
  for (const name of matches.length ? matches : [distro ?? '__default__']) {
    wsl[name] = accountId
  }
  return wsl
}
