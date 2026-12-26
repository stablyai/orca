import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import {
  agentRowStateDecaysAfter,
  resolveAgentRowState
} from '#shared/agent-status/presentation/agent-row-decay-state'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { formatAgentToolPreviewLine } from '#shared/agent-status/presentation/agent-tool-preview'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import {
  clampUsedPercent,
  normalizeUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { isSpendWithoutLimit } from '#shared/agent-usage/display/usage-provider-windows'
import { validResetAt } from '#shared/agent-usage/rate-limits/rate-limit-reset-format'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import type {
  NotchHudSession,
  NotchHudSessionState,
  NotchHudState,
  NotchHudStrings,
  NotchHudUsage
} from '#shared/notch-hud/notch-hud-types'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import {
  isAntigravityStatusBarItemAvailable,
  isStatusBarItemAvailable,
  isZcodeStatusBarItemAvailable
} from '@/components/status-bar/composition/status-bar-agent-gating'
import {
  buildStatusBarUsageSettings,
  getVisibleUsageProvider
} from '@/components/status-bar/composition/status-bar-provider-visibility'
import { formatBalanceOnlyLabel } from '@/components/status-bar/usage/format-compact-extra-usage'
import { getUsageHealthTone } from '@/components/status-bar/usage/usage-health-tone'
import {
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection,
  sortUsageRosterProviders
} from '@/components/status-bar/usage/usage-headline-sections'
import { formatBareUsagePercentage } from '@/components/status-bar/usage/usage-percentage-label'
import { formatSummaryPoolGroupLabel } from '@/components/status-bar/usage/usage-pool-label'
import { getUsageRosterRowState } from '@/components/status-bar/usage/usage-roster-row-state'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { readBots } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import type { AppState } from '@/store/types'

const TITLE_LIMIT = 1_200
const RESULT_LIMIT = 4_000

function oneLine(value: string | null | undefined): string {
  return value?.replace(/\s+/g, ' ').trim() ?? ''
}

function clip(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`
}

function sessionState(entry: AgentStatusEntry): NotchHudSessionState {
  if (entry.state === 'working') {
    return 'working'
  }
  if (entry.state === 'done') {
    return 'done'
  }
  return 'waiting'
}

/** The final answer a finished row would carry, or the last line for a row still working. */
function lastAssistantText(entry: AgentStatusEntry): string {
  return markdownPlainText(
    entry.lastAssistantMessage ??
      (entry.sessionBoundary ? entry.lastCompletedAssistantMessage : undefined) ??
      ''
  )
}

function sessionSnapshot(
  state: AppState,
  paneKey: string,
  entry: AgentStatusEntry
): NotchHudSession {
  const worktree =
    entry.worktreeId != null ? findKnownWorktreeById(state, entry.worktreeId) : undefined
  const labels =
    entry.worktreeId != null
      ? getNotificationWorkspaceLabels(state, entry.worktreeId, entry.terminalTitle)
      : undefined
  const agent = entry.agentType ?? 'unknown'
  const status = sessionState(entry)
  const workspaceLabel = labels?.worktreeLabel ?? worktree?.displayName
  const repoLabel = labels?.repoLabel
  const branch =
    worktree && 'branch' in worktree && typeof worktree.branch === 'string'
      ? worktree.branch
      : undefined
  const workspace = repoLabel ?? workspaceLabel
  const contextBranch =
    branch && branch !== workspace
      ? branch
      : workspaceLabel && workspaceLabel !== workspace
        ? workspaceLabel
        : undefined
  const primary = oneLine(getAgentRowPrimaryText(entry))
  const title =
    oneLine(entry.terminalTitle) || primary || workspaceLabel || formatAgentTypeLabel(agent)
  const tool = oneLine(formatAgentToolPreviewLine(entry, false, true))
  const lastRaw = lastAssistantText(entry)
  const last = oneLine(lastRaw)
  const detail = status === 'done' ? last || tool : tool || last || oneLine(entry.prompt)
  const result = status === 'done' ? clip(lastRaw.trim(), RESULT_LIMIT) : ''
  const bot =
    entry.worktreeId != null
      ? findBotByWorkspace(readBots(), entry.worktreeId, worktree?.hostId)
      : null
  return {
    id: paneKey,
    agent,
    title: clip(title, TITLE_LIMIT),
    state: status,
    ...((entry.firstStateStartedAt ?? entry.stateStartedAt)
      ? { startedAt: entry.firstStateStartedAt ?? entry.stateStartedAt }
      : {}),
    ...(detail ? { detail: clip(detail, 300) } : {}),
    ...(result ? { result } : {}),
    ...(workspace ? { workspace } : {}),
    ...(contextBranch ? { branch: contextBranch } : {}),
    ...(bot ? { bot: bot.name } : {})
  }
}

/** Build the exact same filtered & sorted provider roster that StatusBarUsageArea / UsageRosterPanel renders. */
function selectRosterProviders(state: AppState, now: number): ProviderRateLimits[] {
  const { rateLimits, settings, statusBarItems, detectedAgentIds } = state
  const usageSettings = buildStatusBarUsageSettings({
    rateLimits,
    settings,
    remoteOwned: false,
    isWslOwner: false,
    detectedAgentIds
  })
  const visibleClaude = getVisibleUsageProvider('claude', rateLimits.claude, usageSettings)
  const visibleCodex = getVisibleUsageProvider('codex', rateLimits.codex, usageSettings)
  const visibleGemini = getVisibleUsageProvider('gemini', rateLimits.gemini, usageSettings)
  const visibleKimi = getVisibleUsageProvider('kimi', rateLimits.kimi, usageSettings)
  const visibleAntigravity = getVisibleUsageProvider(
    'antigravity',
    rateLimits.antigravity,
    usageSettings
  )
  const visibleGrok = getVisibleUsageProvider('grok', rateLimits.grok, usageSettings)
  const visibleZcode = getVisibleUsageProvider('zcode', rateLimits.zcode, usageSettings)
  const visibleMuse = getVisibleUsageProvider('muse', rateLimits.muse, usageSettings)

  const showCliProvider = (
    id: 'claude' | 'codex' | 'gemini' | 'kimi' | 'grok' | 'muse',
    visible: ProviderRateLimits | null
  ): boolean =>
    visible !== null &&
    statusBarItems.includes(id) &&
    isStatusBarItemAvailable(id, detectedAgentIds)

  const showAntigravity =
    visibleAntigravity !== null &&
    statusBarItems.includes('antigravity') &&
    isAntigravityStatusBarItemAvailable(
      detectedAgentIds,
      visibleAntigravity,
      rateLimits.antigravityTarget,
      usageSettings.antigravityConfigured
    )
  const showZcode =
    visibleZcode !== null &&
    statusBarItems.includes('zcode') &&
    isZcodeStatusBarItemAvailable(detectedAgentIds, rateLimits.zcodePlanApiKeyConfigured)

  const credentialUsage = (
    id: ProviderRateLimits['provider'],
    limits: ProviderRateLimits | null
  ): ProviderRateLimits | null =>
    statusBarItems.includes(id) ? getVisibleUsageProvider(id, limits, usageSettings) : null

  const readings = [
    showCliProvider('claude', visibleClaude) ? visibleClaude : null,
    showCliProvider('codex', visibleCodex) ? visibleCodex : null,
    showCliProvider('gemini', visibleGemini) ? visibleGemini : null,
    showAntigravity ? visibleAntigravity : null,
    credentialUsage('opencode-go', rateLimits.opencodeGo),
    showCliProvider('kimi', visibleKimi) ? visibleKimi : null,
    credentialUsage('minimax', rateLimits.minimax),
    showCliProvider('grok', visibleGrok) ? visibleGrok : null,
    credentialUsage('cursor', rateLimits.cursor),
    credentialUsage('copilot', rateLimits.copilot),
    showZcode ? visibleZcode : null,
    showCliProvider('muse', visibleMuse) ? visibleMuse : null,
    credentialUsage('deepseek', rateLimits.deepseek),
    credentialUsage('mistral-vibe', rateLimits.mistralVibe)
  ].filter((p): p is ProviderRateLimits => p !== null)

  return sortUsageRosterProviders(readings.map((p) => usageAfterReset(p, now)))
}

function mapProviderUsageRow(
  p: ProviderRateLimits,
  display: UsagePercentageDisplay
): NotchHudUsage {
  const plan = formatPlanLabel(p.planType, p.provider)
  const headline = getUsageHeadlineSection(p, translate)
  const showSpend = isSpendWithoutLimit(p.extraUsage)

  if (!headline && (p.prepaidBalance || showSpend)) {
    const scoped = showSpend ? getTopScopedSection(p, translate) : null
    const scopedFlag = scoped
      ? `${formatSummaryPoolGroupLabel(p, scoped.window) ?? scoped.label} ${formatBareUsagePercentage(scoped.window.usedPercent, display, translate)}`
      : undefined
    return {
      provider: p.provider,
      ...(plan ? { plan } : {}),
      ...(scopedFlag ? { scopedFlag } : {}),
      note: formatBalanceOnlyLabel(p, translate)
    }
  }

  if (!headline) {
    const only = getTopScopedSection(p, translate)
    if (only) {
      return {
        provider: p.provider,
        ...(plan ? { plan } : {}),
        model: only.label,
        percent: clampUsedPercent(only.window.usedPercent),
        valueText: formatBareUsagePercentage(only.window.usedPercent, display, translate)
      }
    }
    const rowState = getUsageRosterRowState(p, false, translate, 'compact')
    return {
      provider: p.provider,
      ...(plan ? { plan } : {}),
      note:
        rowState.statusLabel ??
        translate(
          'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
          'Usage unavailable'
        )
    }
  }

  const poolLabel = formatSummaryPoolGroupLabel(p, headline.window)
  const headlineUrgent = getUsageHealthTone(headline.window.usedPercent) === 'urgent'
  const scoped = headlineUrgent
    ? p.provider === 'antigravity'
      ? getTopScopedSection(p, translate)
      : null
    : getUrgentScopedSection(p, translate)
  const scopedFlag = scoped
    ? `${formatSummaryPoolGroupLabel(p, scoped.window) ?? scoped.label} ${formatBareUsagePercentage(scoped.window.usedPercent, display, translate)}`
    : undefined
  const blocker = getBlockedUsageWindows(p).get(headline.window)
  const resetsAt = validResetAt((blocker ?? headline.window).resetsAt)

  return {
    provider: p.provider,
    ...(plan ? { plan } : {}),
    ...(poolLabel ? { model: poolLabel } : {}),
    ...(scopedFlag ? { scopedFlag } : {}),
    percent: clampUsedPercent(headline.window.usedPercent),
    valueText: formatBareUsagePercentage(headline.window.usedPercent, display, translate),
    // UsageRosterRowSummary hides reset countdown when an urgent scoped flag is displayed instead.
    ...(!scopedFlag && resetsAt !== null ? { resetsAt } : {})
  }
}

function usageSnapshot(state: AppState, display: UsagePercentageDisplay): NotchHudUsage[] {
  const now = Date.now()
  return selectRosterProviders(state, now).map((p) => mapProviderUsageRow(p, display))
}

function buildNotchHudStrings(
  sessions: readonly NotchHudSession[],
  usageCount: number,
  display: UsagePercentageDisplay
): NotchHudStrings {
  const activeCount = sessions.filter((s) => s.state !== 'done').length
  const workspaceCount = new Set(sessions.map((s) => s.workspace).filter(Boolean)).size
  const botCount = new Set(sessions.map((s) => s.bot).filter(Boolean)).size

  const summaryParts = [
    translate('notchHud.panel.activeSessions', '{{count}} active sessions', {
      count: activeCount,
      defaultValue_one: '{{count}} active session'
    })
  ]
  if (workspaceCount > 0) {
    summaryParts.push(
      translate('notchHud.panel.workspaces', '{{count}} workspaces', {
        count: workspaceCount,
        defaultValue_one: '{{count}} workspace'
      })
    )
  }
  if (botCount > 0) {
    summaryParts.push(
      translate('notchHud.panel.bots', '{{count}} bots', {
        count: botCount,
        defaultValue_one: '{{count}} bot'
      })
    )
  }

  const usageHeading = translate('auto.components.status.bar.UsageRosterPanel.title', 'Usage')
  const allAgents = translate('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')
  const usedLabel =
    display === 'remaining'
      ? translate('auto.components.status.bar.usageUnitLabel.remaining', 'Remaining')
      : translate('auto.components.status.bar.usageUnitLabel.used', 'Used')

  return {
    runningNow: translate('notchHud.panel.runningNow', 'Running now'),
    summary: summaryParts.join(' · '),
    noActiveSessions: translate(
      'notchHud.panel.noActiveSessions',
      'No active agent sessions right now'
    ),
    usageTitle: `${usageHeading} · ${allAgents}`,
    usedLabel,
    usageUnavailable: translate(
      'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
      'Usage unavailable'
    ),
    showAllSessions: translate('notchHud.panel.showAllSessions', 'Show all {{count}} sessions', {
      count: sessions.length
    }),
    showAllAgents: translate('notchHud.panel.showAllAgents', 'Show all {{count}} agents', {
      count: usageCount
    }),
    showLess: translate('notchHud.panel.showLess', 'Show less'),
    openOrca: translate('notchHud.panel.openOrca', 'Open Orca'),
    notchSettings: translate('notchHud.panel.notchSettings', 'Notch settings'),
    botBadge: translate('notchHud.panel.botBadge', 'Bot'),
    done: translate('notchHud.panel.done', 'Done'),
    allActivity: translate('notchHud.panel.allActivity', 'All activity'),
    taskComplete: translate('notchHud.panel.taskComplete', 'Task complete.')
  }
}

/** The compact state the native notch helper draws. */
export function buildNotchHudState(state: AppState): NotchHudState {
  const sessions: NotchHudSession[] = []
  const now = Date.now()
  for (const [paneKey, entry] of state.agentStatusByPaneKey) {
    const projected = resolveAgentRowState(entry, now, true)
    if (projected === 'idle' || projected === 'unverifiable') {
      continue
    }
    sessions.push(sessionSnapshot(state, paneKey, entry))
  }
  const display = normalizeUsagePercentageDisplay(state.usagePercentageDisplay)
  const usage = usageSnapshot(state, display)
  return {
    type: 'state',
    language: getIntlLocale(),
    strings: buildNotchHudStrings(sessions, usage.length, display),
    sessions,
    usage
  }
}

/** Next time-dependent status or quota boundary, including while the main window is hidden. */
export function nextNotchHudUpdateAt(state: AppState, now: number): number | undefined {
  let next = Infinity
  for (const entry of state.agentStatusByPaneKey.values()) {
    const expiry = agentRowStateDecaysAfter(entry)
    if (expiry !== undefined && expiry >= now) {
      next = Math.min(next, expiry + 1)
    }
  }
  for (const provider of selectRosterProviders(state, now)) {
    for (const window of [
      provider.session,
      provider.weekly,
      provider.fableWeekly,
      provider.monthly,
      ...(provider.buckets ?? [])
    ]) {
      const reset = validResetAt(window?.resetsAt)
      if (reset !== null && reset >= now) {
        next = Math.min(next, reset + 1)
      }
    }
  }
  return Number.isFinite(next) ? next : undefined
}
