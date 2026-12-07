import React from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ClaudeSwitcherMenu } from '../accounts/ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from '../accounts/CodexSwitcherMenu'
import { AntigravitySwitcherMenu } from '../accounts/AntigravitySwitcherMenu'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import type { UsageRowParts } from './UsageRowGroup'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'
import { isOwnerNotSetUpPlaceholder } from './owner-usage-rate-limits'

/**
 * The status bar roster's row routes: each provider's drill-in receives the row's content and its
 * actions as one value. Returns null for rows that keep the roster's default item.
 */
export function renderStatusBarUsageRow(
  p: ProviderRateLimits,
  row: UsageRowParts,
  ownerUsage: OwnerUsageRateLimits,
  openDetailsLabel: string
): React.ReactNode {
  // Why: a placeholder has nothing to drill into; its row opens the host's accounts.
  if (isOwnerNotSetUpPlaceholder(p)) {
    return null
  }
  // Claude/Codex detail panels also expose account switching and runtime controls.
  if (p.provider === 'claude') {
    return <ClaudeSwitcherMenu claude={p} ownerUsage={ownerUsage} submenuRow={row} />
  }
  if (p.provider === 'codex') {
    return <CodexSwitcherMenu codex={p} ownerUsage={ownerUsage} submenuRow={row} />
  }
  if (p.provider === 'antigravity') {
    return <AntigravitySwitcherMenu antigravity={p} ownerUsage={ownerUsage} submenuRow={row} />
  }
  return <ProviderDetailsMenu provider={p} submenuRow={row} ariaLabel={openDetailsLabel} />
}
