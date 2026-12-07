import { createUsageProviderApi } from '../../../../preload/usage/usage-provider-api'
import type { PreloadApi } from '../../../../preload/api-types'
import type { ClaudeUsageScanState } from '../../../../shared/agent-usage/analytics/claude-usage-types'
import type { CodexUsageScanState } from '../../../../shared/agent-usage/analytics/codex-usage-types'
import type { CopilotUsageSnapshot } from '../../../../shared/agent-usage/analytics/copilot-usage-types'
import type { MuseUsageSnapshot } from '../../../../shared/agent-usage/analytics/muse-usage-types'
import type { OpenCodeUsageSnapshot } from '../../../../shared/agent-usage/analytics/opencode-usage-types'

type UsageApiKey = keyof Pick<
  PreloadApi,
  'claudeUsage' | 'codexUsage' | 'openCodeUsage' | 'museUsage' | 'copilotUsage'
>

type IdleScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
}

/** Fixed clock for fixture screenshots so PR captures never show the author's "now". */
export const USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS = Date.UTC(2026, 10, 15, 18, 30, 0)

export function fixtureUsageScanState<THasData extends string>(
  flags: { enabled: boolean; hasData: boolean },
  hasDataKey: THasData
): IdleScanState & Record<THasData, boolean> {
  return {
    enabled: flags.enabled,
    isScanning: false,
    lastScanStartedAt: flags.hasData ? USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS - 4_000 : null,
    lastScanCompletedAt: flags.hasData ? USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS : null,
    lastScanError: null,
    [hasDataKey]: flags.hasData
  } as IdleScanState & Record<THasData, boolean>
}

/** Local YYYY-MM-DD for fixture heatmap rows (matches overview recent-day keys). */
function formatFixtureLocalDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Build daily fixture rows inside the live heatmap window.
 * `startDayOffset` staggers providers (1/3/6) as days before the newest row; rows always
 * end near today so captures stay populated after fixed calendar months roll off.
 */
export function fixtureUsageDailyTokens(startDayOffset: number, count: number, scale: number) {
  const newest = new Date()
  newest.setHours(12, 0, 0, 0)
  // Keep the series inside the 42-day overview heatmap ending at local today.
  newest.setDate(newest.getDate() - Math.max(0, startDayOffset - 1))
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(newest)
    date.setDate(newest.getDate() - (count - 1 - index))
    const day = formatFixtureLocalDay(date)
    const inputTokens = scale + index * 9_500
    const cachedInputTokens = Math.round(inputTokens * 0.25)
    const outputTokens = Math.round(scale * 0.4) + index * 4_800
    const reasoningOutputTokens = index % 4 === 0 ? 1_800 : 0
    return {
      day,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
      totalTokens: inputTokens + outputTokens
    }
  })
}

function noopUsageApi(prefix: UsageApiKey, scanState: IdleScanState): PreloadApi[UsageApiKey] {
  return createUsageProviderApi(
    {
      invoke: async (method) => {
        if (method.endsWith(':getScanState')) {
          return scanState
        }
        if (method.endsWith(':setEnabled')) {
          return { ...scanState, enabled: true, isScanning: false }
        }
        if (method.endsWith(':refresh')) {
          return scanState
        }
        return null
      }
    },
    prefix
  )
}

function snapshotUsageApi(
  prefix: UsageApiKey,
  snapshot: OpenCodeUsageSnapshot | MuseUsageSnapshot | CopilotUsageSnapshot
): PreloadApi[UsageApiKey] {
  return createUsageProviderApi(
    {
      invoke: async (method) => {
        if (method.endsWith(':getScanState')) {
          return snapshot.scanState
        }
        if (method.endsWith(':getSnapshot')) {
          return snapshot
        }
        if (method.endsWith(':setEnabled')) {
          return { ...snapshot.scanState, enabled: true, isScanning: false }
        }
        if (method.endsWith(':refresh')) {
          return snapshot.scanState
        }
        return null
      }
    },
    prefix
  )
}

/** Stub usage RPCs so UsageOverviewPane fixtures keep seeded store data without a runtime host. */
export function installUsageOverviewFixtureApis(args: {
  openCode: OpenCodeUsageSnapshot
  muse: MuseUsageSnapshot
  copilot: CopilotUsageSnapshot
}): void {
  const idleClaude: ClaudeUsageScanState = fixtureUsageScanState(
    { enabled: false, hasData: false },
    'hasAnyClaudeData'
  )
  const idleCodex: CodexUsageScanState = fixtureUsageScanState(
    { enabled: false, hasData: false },
    'hasAnyCodexData'
  )
  Reflect.set(window.api, 'claudeUsage', noopUsageApi('claudeUsage', idleClaude))
  Reflect.set(window.api, 'codexUsage', noopUsageApi('codexUsage', idleCodex))
  Reflect.set(window.api, 'openCodeUsage', snapshotUsageApi('openCodeUsage', args.openCode))
  Reflect.set(window.api, 'museUsage', snapshotUsageApi('museUsage', args.muse))
  Reflect.set(window.api, 'copilotUsage', snapshotUsageApi('copilotUsage', args.copilot))
}
