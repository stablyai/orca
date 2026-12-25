import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import {
  getUsageWindowSections,
  type UsageWindowSection
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCompactResetDuration, formatWindowLabel } from './rate-limit-window-localized-label'
import { formatPoolCardLabel } from './usage-pool-label'

export function dshGatewayLabel(t: Translate): string {
  const source = t('auto.components.settings.DeepSeekAccountsSection.gatewayTitle', 'Local gateway')
  return `${TUI_AGENT_DISPLAY_NAMES.dsh} · ${source}`
}

export function DshGatewayChip({
  className,
  model
}: {
  className: string
  model: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className={className} title={`${dshGatewayLabel(t)} · ${model}`}>
      <ProviderIcon provider="deepseek" size={12} />
      <span>{t('auto.components.status.bar.StatusBar.gatewayConnected', 'Connected')}</span>
    </span>
  )
}

// Status bar chips read these without pulling ProviderPanel's detail sections into startup.
export function formatTimeAgo(ts: number, t: Translate = translate): string {
  const diff = Date.now() - ts
  if (diff < 60_000) {
    return t('auto.components.status.bar.tooltip.justNow', 'just now')
  }
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) {
    return t('auto.components.status.bar.tooltip.minutesAgo', '{{minutes}}m ago', {
      minutes: mins
    })
  }
  const hours = Math.floor(mins / 60)
  return t('auto.components.status.bar.tooltip.hoursAgo', '{{hours}}h ago', { hours })
}

export function formatResetCreditExpiry(
  expiresAt: number | null | undefined,
  count: number,
  t: Translate = translate
): string | null {
  // Why truthy: a zero expiry has always meant none reported.
  if (!expiresAt || validResetAt(expiresAt) === null) {
    return null
  }
  const duration = formatCompactResetDuration(expiresAt - Date.now(), t)
  if (duration === 'now') {
    return count > 1
      ? t('auto.components.status.bar.tooltip.7ec6e030a0', 'Next expires now')
      : t('auto.components.status.bar.tooltip.d1e442a9e5', 'Expires now')
  }
  return count > 1
    ? t('auto.components.status.bar.tooltip.6cf9eaed10', 'Next expires in {{value0}}', {
        value0: duration
      })
    : t('auto.components.status.bar.tooltip.20ad66aed1', 'Expires in {{value0}}', {
        value0: duration
      })
}

const AGENT_ICON_PROVIDERS = [
  'gemini',
  'kimi',
  'antigravity',
  'grok',
  'zcode',
  'muse',
  'cursor',
  'copilot',
  'mistral-vibe'
] as const

export function ProviderIcon({
  provider,
  size = 13
}: {
  provider: string
  size?: number
}): React.JSX.Element {
  if (provider === 'codex') {
    return <OpenAIIcon size={size} />
  }
  if (provider === 'opencode-go') {
    return <OpenCodeGoIcon size={size} />
  }
  if (provider === 'minimax') {
    return <MiniMaxIcon size={size} />
  }
  if (provider === 'deepseek') {
    return <AgentIcon agent="dsh" size={size} />
  }
  const agent = AGENT_ICON_PROVIDERS.find((entry) => entry === provider)
  if (agent) {
    return <AgentIcon agent={agent} size={size} />
  }
  return <ClaudeIcon size={size} />
}

export function getWindowSections(
  p: ProviderRateLimits,
  t?: Translate
): { label: string; window: RateLimitWindow | null }[] {
  const poolLabels = createPoolGroupLabelIndex(p.buckets ?? [])
  return getUsageWindowSections(p).map((section) => ({
    label: getWindowSectionLabel(section, poolLabels, t),
    window: section.window
  }))
}

function getWindowSectionLabel(
  section: UsageWindowSection,
  poolLabels: PoolGroupLabelIndex,
  t: Translate = translate
): string {
  switch (section.kind) {
    case 'bucket':
      return isGroupedUsagePool(section.window)
        ? formatPoolCardLabel(section.window, poolLabels, t)
        : section.name
    case 'session':
      // Why: name the window by its length ("5h") when known, matching the roster and status bar.
      return section.window && section.window.windowMinutes > 0
        ? formatWindowLabel(section.window.windowMinutes)
        : t('auto.components.status.bar.tooltip.94038ad2fa', 'Session')
    case 'weekly':
      return t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
    case 'fableWeekly':
      return t('auto.components.status.bar.tooltip.a79c64f87e', 'Fable')
    case 'monthly':
      return t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')
    case 'plan':
      return t('auto.components.status.bar.tooltip.cursor.plan', 'Plan')
    case 'mcp':
      return t('auto.components.status.bar.tooltip.zcode.mcp', 'MCP')
  }
}
