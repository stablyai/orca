import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

/**
 * Places unlabeled windows under the shared Weekly and 5h headers: a lone weekly or session
 * window keeps its own column and leaves the other empty. Any other lone window keeps its label.
 */
export function usageColumnSlots<T extends { window: RateLimitWindow }>(
  limits: Pick<ProviderRateLimits, 'weekly' | 'session'>,
  sections: readonly T[],
  labeled: boolean
): { slots: (T | null)[]; labeled: boolean } {
  const [only] = sections
  if (labeled || sections.length !== 1 || !only) {
    return { slots: [...sections], labeled }
  }
  if (only.window === limits.weekly) {
    return { slots: [only, null], labeled: false }
  }
  if (only.window === limits.session) {
    return { slots: [null, only], labeled: false }
  }
  return { slots: [only], labeled: true }
}
