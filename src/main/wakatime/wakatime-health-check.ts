import type {
  WakaTimeConnectionState,
  WakaTimeCurrentActivity,
  WakaTimeHealthCheckItem,
  WakaTimeHealthCheckResult,
  WakaTimeSettings,
  WakaTimeStatusSnapshot,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { isValidWakaTimeApiKey } from './wakatime-config-file'
import type { WakaTimeHeartbeatBuffer } from './wakatime-heartbeat-buffer'
import type { WakaTimeRuntimeEnvironment } from './wakatime-runtime-environment'

export function buildWakaTimeHealthCheckResult(input: {
  env: WakaTimeRuntimeEnvironment
  lastError: string | null
  enabled: boolean
  paused: boolean
  today: WakaTimeTodaySummary | null
  buffer: WakaTimeHeartbeatBuffer
  sentCountSession: number
}): WakaTimeHealthCheckResult {
  const { env, buffer } = input
  const hasKey = Boolean(env.apiKey)
  const keyValid = env.apiKey ? isValidWakaTimeApiKey(env.apiKey, env.apiUrl) : false
  const items: WakaTimeHealthCheckItem[] = [
    {
      id: 'cli-binary',
      label: 'wakatime-cli binary',
      status: env.cliPath ? 'ok' : 'error',
      detail: env.cliPath
        ? `${env.cliPath} (${env.cliVersion ?? 'unknown'})`
        : (input.lastError ?? 'Not installed')
    },
    {
      id: 'api-key',
      label: 'API key',
      status: hasKey ? (keyValid ? 'ok' : 'warn') : 'error',
      detail: !hasKey
        ? 'No API key found in Orca, WAKATIME_API_KEY, or ~/.wakatime.cfg'
        : `Configured via ${env.apiKeySource}`
    },
    { id: 'api-url', label: 'API endpoint', status: 'ok', detail: env.apiUrl },
    {
      id: 'tracking-state',
      label: 'Tracking status',
      status: input.enabled && !input.paused ? 'ok' : 'warn',
      detail: !input.enabled ? 'Disabled' : input.paused ? 'Paused' : 'Active'
    },
    {
      id: 'api-reachability',
      label: 'WakaTime API check',
      status: input.today ? 'ok' : 'warn',
      detail: input.today
        ? `Connected (today: ${input.today.text})`
        : 'Could not fetch today summary'
    },
    {
      id: 'queue',
      label: 'Heartbeat queue',
      status: 'ok',
      detail: `${buffer.queuedCount} queued, ${input.sentCountSession} sent this session`
    }
  ]
  return {
    checkedAt: Date.now(),
    ok: items.every((item) => item.status !== 'error'),
    items
  }
}

export async function runWakaTimeHealthCheck(input: {
  refreshCredentials: () => Promise<void>
  ensureCliReady: () => Promise<string | null>
  refreshToday: () => Promise<WakaTimeTodaySummary | null>
  didLastTodayRefreshSucceed: () => boolean
  env: WakaTimeRuntimeEnvironment
  lastError: string | null
  enabled: boolean
  paused: boolean
  buffer: WakaTimeHeartbeatBuffer
  sentCountSession: number
}): Promise<WakaTimeHealthCheckResult> {
  await input.refreshCredentials()
  const cliPath = await input.ensureCliReady()
  const fetched = cliPath || input.env.oauthToken ? await input.refreshToday() : null
  return buildWakaTimeHealthCheckResult({
    env: input.env,
    lastError: input.lastError,
    enabled: input.enabled,
    paused: input.paused,
    today: input.didLastTodayRefreshSucceed() ? fetched : null,
    buffer: input.buffer,
    sentCountSession: input.sentCountSession
  })
}

export function buildWakaTimeStatusSnapshot(input: {
  settings: Pick<WakaTimeSettings, 'enabled' | 'browserTrackMode'>
  paused: boolean
  env: WakaTimeRuntimeEnvironment
  connectionState: WakaTimeConnectionState
  lastError: string | null
  today: WakaTimeTodaySummary | null
  currentActivity: WakaTimeCurrentActivity | null
  buffer: WakaTimeHeartbeatBuffer
  sentCountSession: number
  lastSentAt: number | null
}): WakaTimeStatusSnapshot {
  const { env, buffer, settings } = input
  return {
    enabled: settings.enabled,
    paused: input.paused,
    browserTrackMode: settings.browserTrackMode,
    cliState: env.cliState,
    cliVersion: env.cliVersion,
    cliPath: env.cliPath,
    hasApiKey: Boolean(env.apiKey),
    apiKeySource: env.apiKeySource,
    hasOAuthToken: Boolean(env.oauthToken),
    oauthTokenSource: env.oauthTokenSource,
    apiUrl: env.apiUrl,
    connectionState: input.connectionState,
    lastError: input.lastError,
    today: input.today,
    currentActivity: input.currentActivity,
    queuedCount: buffer.queuedCount,
    sentCountSession: input.sentCountSession,
    activeAgentCount: 0,
    relayActive: false,
    relayTargetMode: 'open',
    relayProjects: [],
    openProjectCount: 0,
    lastSentAt: input.lastSentAt,
    recentEvents: buffer.getRecentEvents(),
    recentCliCalls: buffer.getRecentCliCalls()
  }
}
