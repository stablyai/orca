import type {
  WakaTimeTodayBreakdownItem,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { runWakaTimeTodayWithFallback } from './wakatime-cli-runner'
import type { WakaTimeHeartbeatBuffer } from './wakatime-heartbeat-buffer'
import type { WakaTimeRuntimeEnvironment } from './wakatime-runtime-environment'

const TODAY_FETCH_THROTTLE_MS = 60_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function parseBreakdownItems(value: unknown): WakaTimeTodayBreakdownItem[] {
  if (!Array.isArray(value)) {
    return []
  }
  const items: WakaTimeTodayBreakdownItem[] = []
  for (const entry of value) {
    if (
      isRecord(entry) &&
      typeof entry.name === 'string' &&
      typeof entry.text === 'string' &&
      typeof entry.total_seconds === 'number'
    ) {
      items.push({ name: entry.name, text: entry.text, totalSeconds: entry.total_seconds })
      if (items.length >= 8) {
        break
      }
    }
  }
  return items
}

export function parseWakaTimeTodayJson(
  raw: string,
  source: 'oauth' | 'cli' = 'cli'
): WakaTimeTodaySummary | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    // OAuth /summaries?range=today returns { data: [{ grand_total, projects, categories }] };
    // CLI --today --output raw-json returns { data: { grand_total, projects, categories } };
    // CLI --today --output json returns { text: "2 hrs 14 mins", has_team_features: true }.
    const dataNode = Array.isArray(parsed.data)
      ? isRecord(parsed.data[0])
        ? parsed.data[0]
        : null
      : isRecord(parsed.data)
        ? parsed.data
        : parsed

    const grandTotal = dataNode && isRecord(dataNode.grand_total) ? dataNode.grand_total : null
    const rawText =
      typeof grandTotal?.text === 'string' && grandTotal.text.trim().length > 0
        ? grandTotal.text.trim()
        : typeof parsed.text === 'string' && parsed.text.trim().length > 0
          ? parsed.text.trim()
          : '0 mins'
    const totalSeconds =
      typeof grandTotal?.total_seconds === 'number' ? grandTotal.total_seconds : 0
    return {
      text: rawText,
      totalSeconds,
      projects: dataNode ? parseBreakdownItems(dataNode.projects) : [],
      categories: dataNode ? parseBreakdownItems(dataNode.categories) : [],
      fetchedAt: Date.now(),
      source
    }
  } catch {
    return null
  }
}

/** Tracks today's WakaTime summary with credential/endpoint invalidation and staleness fencing. */
export class WakaTimeTodayTracker {
  public today: WakaTimeTodaySummary | null = null
  public lastRefreshSucceeded = false
  private lastFetchAt = 0
  private contextVersion = 0
  private refreshSeq = 0
  private lastContextKey = ''

  public syncContext(env: WakaTimeRuntimeEnvironment): boolean {
    const nextKey = `${env.apiUrl}|${env.oauthToken ?? ''}|${env.apiKey ?? ''}`
    if (nextKey === this.lastContextKey) {
      return false
    }
    this.lastContextKey = nextKey
    this.contextVersion += 1
    this.today = null
    this.lastRefreshSucceeded = false
    this.lastFetchAt = 0
    return true
  }

  public async refresh(options: {
    force: boolean
    env: WakaTimeRuntimeEnvironment
    buffer: WakaTimeHeartbeatBuffer
    ensureCliReady: () => Promise<string | null>
    onUpdated: () => void
  }): Promise<WakaTimeTodaySummary | null> {
    const now = Date.now()
    const hasAuth = Boolean(options.env.oauthToken || options.env.apiKey)
    if (!hasAuth || (!options.force && now - this.lastFetchAt < TODAY_FETCH_THROTTLE_MS)) {
      return hasAuth ? this.today : null
    }
    const version = this.contextVersion
    const seq = ++this.refreshSeq
    this.lastFetchAt = now
    const result = await runWakaTimeTodayWithFallback({
      apiUrl: options.env.apiUrl,
      oauthToken: options.env.oauthToken,
      pluginUserAgent: options.env.pluginUserAgent,
      ensureCliReady: options.ensureCliReady,
      baseArgs: () => options.env.baseCliArgs()
    })
    if (!result || version !== this.contextVersion || seq !== this.refreshSeq) {
      return this.today
    }
    options.buffer.recordCliCall(result.cliCall)
    this.lastRefreshSucceeded = Boolean(result.summary)
    if (result.summary) {
      this.today = result.summary
      options.onUpdated()
    }
    return this.today
  }
}
