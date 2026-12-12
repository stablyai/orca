import { createUsageProviderApi } from '../../../../preload/usage/usage-provider-api'
import type { PreloadApi } from '../../../../preload/api-types'
import type { ClaudeUsageScanState } from '../../../../shared/agent-usage/analytics/claude-usage-types'
import type { CodexUsageScanState } from '../../../../shared/agent-usage/analytics/codex-usage-types'
import type { MuseUsageSnapshot } from '../../../../shared/agent-usage/analytics/muse-usage-types'
import type { OpenCodeUsageSnapshot } from '../../../../shared/agent-usage/analytics/opencode-usage-types'
import type { QwenUsageSnapshot } from '../../../../shared/agent-usage/analytics/qwen-usage-types'

type UsageApiKey = keyof Pick<
  PreloadApi,
  'claudeUsage' | 'codexUsage' | 'openCodeUsage' | 'museUsage' | 'qwenUsage'
>

type IdleScanState = {
  enabled: boolean
  isScanning: boolean
  lastScanStartedAt: number | null
  lastScanCompletedAt: number | null
  lastScanError: string | null
}

/** Local midnight today: matches the today-anchored rows without showing the author's clock time. */
const USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS = new Date().setHours(0, 0, 0, 0)

export function fixtureUsageScanState<THasData extends string>(
  flags: { enabled: boolean; hasData: boolean },
  hasDataKey: THasData
): IdleScanState & Record<THasData, boolean> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the computed key is exactly hasDataKey, so the literal has the declared shape.
  return {
    enabled: flags.enabled,
    isScanning: false,
    lastScanStartedAt: flags.hasData ? USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS - 4_000 : null,
    lastScanCompletedAt: flags.hasData ? USAGE_OVERVIEW_FIXTURE_UPDATED_AT_MS : null,
    lastScanError: null,
    [hasDataKey]: flags.hasData
  } as IdleScanState & Record<THasData, boolean>
}

function localDayDaysAgo(daysAgo: number): string {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`
}

/** Rows end relative to today because the overview heatmap always anchors on the current date. */
export function fixtureUsageDailyTokens(firstDaysAgo: number, count: number, scale: number) {
  return Array.from({ length: count }, (_, index) => {
    const day = localDayDaysAgo(firstDaysAgo - index)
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
  snapshot: OpenCodeUsageSnapshot | MuseUsageSnapshot | QwenUsageSnapshot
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
  qwen: QwenUsageSnapshot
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
  Reflect.set(window.api, 'qwenUsage', snapshotUsageApi('qwenUsage', args.qwen))
}
