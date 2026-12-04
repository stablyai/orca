import type {
  WakaTimeApiKeySource,
  WakaTimeHealthCheckItem,
  WakaTimeHealthCheckResult,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { isValidWakaTimeApiKey } from './wakatime-config-file'

export function buildWakaTimeHealthCheckResult(input: {
  cliPath: string | null
  cliVersion: string | null
  lastError: string | null
  apiKey: string | null
  apiKeySource: WakaTimeApiKeySource
  apiUrl: string
  enabled: boolean
  paused: boolean
  today: WakaTimeTodaySummary | null
  queuedCount: number
  sentCountSession: number
}): WakaTimeHealthCheckResult {
  const hasKey = Boolean(input.apiKey)
  const keyValid = input.apiKey ? isValidWakaTimeApiKey(input.apiKey, input.apiUrl) : false
  const items: WakaTimeHealthCheckItem[] = [
    {
      id: 'cli-binary',
      label: 'wakatime-cli binary',
      status: input.cliPath ? 'ok' : 'error',
      detail: input.cliPath
        ? `${input.cliPath} (${input.cliVersion ?? 'unknown'})`
        : (input.lastError ?? 'Not installed')
    },
    {
      id: 'api-key',
      label: 'API key',
      status: hasKey ? (keyValid ? 'ok' : 'warn') : 'error',
      detail: !hasKey
        ? 'No API key found in Orca, WAKATIME_API_KEY, or ~/.wakatime.cfg'
        : `Configured via ${input.apiKeySource}`
    },
    { id: 'api-url', label: 'API endpoint', status: 'ok', detail: input.apiUrl },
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
      detail: `${input.queuedCount} queued, ${input.sentCountSession} sent this session`
    }
  ]
  return {
    checkedAt: Date.now(),
    ok: items.every((item) => item.status !== 'error'),
    items
  }
}
