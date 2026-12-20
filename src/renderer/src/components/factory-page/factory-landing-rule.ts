/** An org counts only with an engine URL; with none the panel just reads the local factory database. */
export function isFactoryEngineConfigured(values: Record<string, unknown>): boolean {
  const { engineUrl, organisations } = values
  if (typeof engineUrl === 'string' && engineUrl.trim()) {
    return true
  }
  try {
    const entries: unknown = JSON.parse(String(organisations ?? ''))
    return (
      Array.isArray(entries) &&
      entries.some((entry) => String(entry?.engineUrl ?? '').trim() !== '')
    )
  } catch {
    return false
  }
}

export type FactoryLandingState = {
  activeView: string
  activeModal: string
  activeWorktreeId: string | null
  landedBefore: boolean
}

/**
 * Lands once per profile; afterwards the restored view wins. A changed worktree or an
 * open modal means a deep link or activation got there first.
 */
export function shouldLandOnFactory(
  atStartup: FactoryLandingState,
  now: FactoryLandingState
): boolean {
  return (
    !atStartup.landedBefore &&
    now.activeView === 'terminal' &&
    now.activeModal === 'none' &&
    now.activeWorktreeId === atStartup.activeWorktreeId
  )
}
