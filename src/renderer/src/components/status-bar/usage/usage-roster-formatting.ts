import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isCodexPlanWorkspaceLabel } from '../../../../../shared/agent-accounts/codex/codex-plan-workspace-label'

// Anthropic renamed Max 5x to Max and Max 20x to Ultra; Claude Code still stores the old tiers.
const RENAMED_CLAUDE_PLANS = new Map([
  ['max_5x', 'Max'],
  ['max_20x', 'Ultra']
])

export function formatPlanLabel(
  planType: string | null | undefined,
  provider: ProviderRateLimits['provider'] | undefined
): string | null {
  const lower = planType?.trim().toLowerCase()
  // Codex reports "unknown" when it cannot tell; that is no plan, not a plan named Unknown.
  if (!lower || lower === 'unknown') {
    return null
  }
  const renamed = provider === 'claude' ? RENAMED_CLAUDE_PLANS.get(lower) : undefined
  if (renamed) {
    return renamed
  }
  return lower
    .split(/[\s_-]+/)
    .map((word) => (word === 'chatgpt' ? 'ChatGPT' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

/** "Personal (Pro)" from an account's own reading; a saved Codex label may already name its plan. */
export function formatDetailWithPlan(
  detail: string | null | undefined,
  reading: ProviderRateLimits | null | undefined
): string | null | undefined {
  const plan = formatPlanLabel(reading?.planType, reading?.provider)
  if (
    !plan ||
    (reading?.provider === 'codex' && detail?.split(' · ').some(isCodexPlanWorkspaceLabel))
  ) {
    return detail
  }
  return detail ? `${detail} (${plan})` : plan
}
