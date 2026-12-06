import { runProcess } from '@orca/process-host'
import type {
  WakaTimeActivityEvent,
  WakaTimeCliCallRecord,
  WakaTimeConnectionState,
  WakaTimePipelineStage,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { buildWakaTimeHeartbeatArgs, serializeExtraHeartbeats } from './wakatime-cli-codec'
import { parseWakaTimeTodayJson } from './wakatime-today-tracker'

export const MAX_WAKATIME_LAUNCH_RETRY_BACKOFF_MS = 5 * 60_000

export function computeWakaTimeLaunchRetryDelayMs(
  flushIntervalSeconds: number,
  consecutiveFailures: number
): number {
  const baseDelay = flushIntervalSeconds * 1000
  return Math.min(
    MAX_WAKATIME_LAUNCH_RETRY_BACKOFF_MS,
    baseDelay * 2 ** Math.min(Math.max(0, consecutiveFailures - 1), 6)
  )
}

export type HeartbeatBatchOutcome = {
  connectionState: WakaTimeConnectionState
  lastError: string | null
  pipelineStage: WakaTimePipelineStage
  sentCount: number
  cliCall: Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>
}

function classifyHeartbeatExit(
  code: number | null,
  stderr: string,
  stdout: string,
  batchSize: number
): Pick<HeartbeatBatchOutcome, 'connectionState' | 'lastError' | 'pipelineStage' | 'sentCount'> {
  if (code === 0) {
    return {
      connectionState: 'connected',
      lastError: null,
      pipelineStage: 'send_succeeded',
      sentCount: batchSize
    }
  }
  if (code === 102 || code === 112) {
    return {
      connectionState: 'offline',
      lastError: 'Offline (queued locally by wakatime-cli)',
      pipelineStage: 'send_offline',
      sentCount: 0
    }
  }
  if (code === 103) {
    return {
      connectionState: 'config-error',
      lastError: 'WakaTime config file (~/.wakatime.cfg) parsing error',
      pipelineStage: 'send_failed',
      sentCount: 0
    }
  }
  if (code === 104) {
    return {
      connectionState: 'invalid-key',
      lastError: 'Invalid WakaTime API key',
      pipelineStage: 'send_failed',
      sentCount: 0
    }
  }
  return {
    connectionState: 'error',
    lastError: stderr.trim() || stdout.trim() || `wakatime-cli exited with code ${code}`,
    pipelineStage: 'send_failed',
    sentCount: 0
  }
}

export async function runWakaTimeHeartbeatBatch(options: {
  cliPath: string
  baseArgs: readonly string[]
  batch: readonly WakaTimeActivityEvent[]
  syncAiHeartbeats?: boolean
}): Promise<HeartbeatBatchOutcome> {
  const [primary, ...extras] = options.batch
  const args = buildWakaTimeHeartbeatArgs(options.baseArgs, primary, extras.length > 0, {
    syncAiHeartbeats: options.syncAiHeartbeats
  })
  const input = extras.length > 0 ? serializeExtraHeartbeats(extras) : undefined
  const startedAt = Date.now()
  try {
    const result = await runProcess({ program: options.cliPath, args, input, timeoutMs: 30_000 })
    const durationMs = Date.now() - startedAt
    const classified = classifyHeartbeatExit(
      result.code,
      result.stderr,
      result.stdout,
      options.batch.length
    )
    return {
      ...classified,
      cliCall: {
        kind: 'heartbeat',
        exitCode: result.code,
        durationMs,
        heartbeatCount: options.batch.length,
        error:
          result.code !== 0 ? result.stderr.trim() || result.stdout.trim() || undefined : undefined
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      connectionState: 'error',
      lastError: message,
      pipelineStage: 'send_failed',
      sentCount: 0,
      cliCall: {
        kind: 'heartbeat',
        exitCode: null,
        durationMs: Date.now() - startedAt,
        heartbeatCount: options.batch.length,
        error: message
      }
    }
  }
}

export async function runWakaTimeOAuthTodaySummary(options: {
  apiUrl: string
  oauthToken: string
  pluginUserAgent: string
}): Promise<{
  summary: WakaTimeTodaySummary | null
  cliCall: Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>
}> {
  const startedAt = Date.now()
  const url = `${options.apiUrl.replace(/\/+$/, '')}/users/current/summaries?range=today`
  try {
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${options.oauthToken}`,
        'User-Agent': options.pluginUserAgent
      }
    })
    const body = await response.text()
    const summary = response.ok && body.trim() ? parseWakaTimeTodayJson(body, 'oauth') : null
    return {
      summary,
      cliCall: {
        kind: 'today',
        exitCode: response.ok ? 0 : response.status,
        durationMs: Date.now() - startedAt,
        error: response.ok ? undefined : `OAuth summaries HTTP ${response.status}`
      }
    }
  } catch (error) {
    return {
      summary: null,
      cliCall: {
        kind: 'today',
        exitCode: null,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
}

export async function runWakaTimeTodaySummary(options: {
  cliPath: string
  baseArgs: readonly string[]
}): Promise<{
  summary: WakaTimeTodaySummary | null
  cliCall: Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>
}> {
  const startedAt = Date.now()
  try {
    const result = await runProcess({
      program: options.cliPath,
      args: [...options.baseArgs, '--today', '--output', 'raw-json'],
      timeoutMs: 15_000
    })
    const summary =
      result.code === 0 && result.stdout.trim()
        ? parseWakaTimeTodayJson(result.stdout, 'cli')
        : null
    return {
      summary,
      cliCall: {
        kind: 'today',
        exitCode: result.code,
        durationMs: Date.now() - startedAt,
        error: result.code !== 0 ? result.stderr.trim() || undefined : undefined
      }
    }
  } catch (error) {
    return {
      summary: null,
      cliCall: {
        kind: 'today',
        exitCode: null,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
}

export async function runWakaTimeTodayWithFallback(options: {
  apiUrl: string
  oauthToken: string | null
  pluginUserAgent: string
  ensureCliReady: () => Promise<string | null>
  baseArgs: () => string[]
}): Promise<{
  summary: WakaTimeTodaySummary | null
  cliCall: Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>
} | null> {
  if (options.oauthToken) {
    return runWakaTimeOAuthTodaySummary({
      apiUrl: options.apiUrl,
      oauthToken: options.oauthToken,
      pluginUserAgent: options.pluginUserAgent
    })
  }
  const cliPath = await options.ensureCliReady()
  return cliPath ? runWakaTimeTodaySummary({ cliPath, baseArgs: options.baseArgs() }) : null
}

export async function runWakaTimeAiSync(options: {
  cliPath: string
  baseArgs: readonly string[]
  project?: string
  projectFolder?: string
}): Promise<Omit<WakaTimeCliCallRecord, 'id' | 'timestamp'>> {
  const args = [...options.baseArgs, '--sync-ai-heartbeats']
  if (options.project) {
    args.push('--alternate-project', options.project)
  }
  if (options.projectFolder) {
    args.push('--project-folder', options.projectFolder)
  }
  const startedAt = Date.now()
  try {
    const result = await runProcess({ program: options.cliPath, args, timeoutMs: 20_000 })
    return {
      kind: 'sync-ai',
      exitCode: result.code,
      durationMs: Date.now() - startedAt,
      error: result.code !== 0 ? result.stderr.trim() || undefined : undefined
    }
  } catch (error) {
    return {
      kind: 'sync-ai',
      exitCode: null,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
