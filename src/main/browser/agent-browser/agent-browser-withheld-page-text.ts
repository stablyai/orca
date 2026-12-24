// Pages whose text an action's effects must not return to the agent, such as a dialog showing a
// secret the agent may click but must never read. Features register who decides; nothing else reads.
export type PageTextWithheldTarget = {
  browserPageId?: string
  workspaceId?: string
  url?: string
  /** True when `browserPageId` came from an unresolved caller selector (e.g. desktop bridge alias). */
  unverifiedPageId?: boolean
}

export type PageTextWithheld = (page: PageTextWithheldTarget) => Promise<boolean>

let decide: PageTextWithheld | null = null

export function setPageTextWithheld(next: PageTextWithheld | null): void {
  decide = next
}

export async function isPageTextWithheld(page: PageTextWithheldTarget): Promise<boolean> {
  return (await decide?.(page)) ?? false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/** Strips `effects.page` from an out-of-process browser reply when this host withholds page text.
 *  Uses only a fresh URL from the reply itself so stale cached URLs can never fail open. */
export async function stripWithheldActionEffectsPage(
  result: unknown,
  target: Omit<PageTextWithheldTarget, 'url'>
): Promise<unknown> {
  if (!decide || !isRecord(result)) {
    return result
  }
  const effects = isRecord(result.effects) ? result.effects : null
  if (!effects || !('page' in effects)) {
    return result
  }
  const tab = isRecord(result.tab) ? result.tab : null
  const freshUrl =
    (typeof effects.url === 'string' && effects.url) ||
    (typeof result.url === 'string' && result.url) ||
    (typeof tab?.url === 'string' && tab.url) ||
    undefined
  if (!(await decide({ ...target, url: freshUrl }))) {
    return result
  }
  const { page: _withheld, ...safeEffects } = effects
  return { ...result, effects: safeEffects }
}
