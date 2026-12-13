import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarItem } from '../../../../../shared/ui-chrome/ui-chrome-types'
import {
  getVisibleUsageProvider,
  type UsageProviderSettings
} from './status-bar-provider-visibility'

/** Meters a readable credential establishes on its own: DeepSeek is an API key, and Vibe's CLI
 *  often lives outside PATH (uv's ~/.local/bin), so neither waits for an installed CLI. */
export function getShownCredentialUsageProviders(
  rateLimits: Pick<RateLimitState, 'deepseek' | 'mistralVibe'>,
  usageSettings: Partial<UsageProviderSettings>,
  statusBarItems: readonly StatusBarItem[]
): (ProviderRateLimits | null)[] {
  const shown = (
    id: 'deepseek' | 'mistral-vibe',
    limits: ProviderRateLimits | null
  ): ProviderRateLimits | null =>
    statusBarItems.includes(id) ? getVisibleUsageProvider(id, limits, usageSettings) : null
  return [shown('deepseek', rateLimits.deepseek), shown('mistral-vibe', rateLimits.mistralVibe)]
}
