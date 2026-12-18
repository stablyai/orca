import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { runProcess } from '@orca/process-host'

export type BunAotHealthRole = 'daemon' | 'backend' | 'scanner' | 'sidecar'
export type BunAotHealthRuntimeMode = 'bun_aot' | 'electron_node'

export type BunAotRuntimeHealthPayload = {
  runtime_mode: BunAotHealthRuntimeMode
  child_role: BunAotHealthRole
  ready_ms?: number
  rss_mb?: number
  fallback_reason?: string
}

export type BunAotRuntimeHealthSink = {
  isEnabled: () => boolean
  track: (payload: BunAotRuntimeHealthPayload) => boolean
}

const RSS_SAMPLE_TIMEOUT_MS = 2_000

let activeSink: BunAotRuntimeHealthSink | null = null
const reported = new Set<string>()

export function setBunAotRuntimeHealthSink(sink: BunAotRuntimeHealthSink | null): void {
  activeSink = sink
}

async function readProcessRssMb(pid: number): Promise<number | undefined> {
  if (!Number.isInteger(pid) || pid <= 0 || process.platform === 'win32') {
    return undefined
  }
  if (process.platform === 'linux') {
    try {
      const status = await readFile(`/proc/${String(pid)}/status`, 'utf8')
      const match = /^VmRSS:\s*(\d+)\s+kB$/m.exec(status)
      if (!match) {
        return undefined
      }
      const rssKb = Number.parseInt(match[1], 10)
      return Number.isFinite(rssKb) && rssKb > 0 ? Math.round(rssKb / 1024) : undefined
    } catch {
      return undefined
    }
  }
  try {
    const result = await runProcess({
      program: 'ps',
      args: ['-o', 'rss=', '-p', String(pid)],
      timeoutMs: RSS_SAMPLE_TIMEOUT_MS,
      maxOutputBytes: 1024,
      env: { ...process.env, LC_ALL: 'C', LANG: 'C' }
    })
    const rssKb = Number.parseInt(result.stdout.trim(), 10)
    return result.code === 0 && Number.isFinite(rssKb) && rssKb > 0
      ? Math.round(rssKb / 1024)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Times a desktop helper from spawn to ready and emits `bun_aot_runtime_health` once per
 * `(child_role, runtime_mode)` per session when telemetry is enabled.
 */
export function startBunAotHelperHealthProbe(
  childRole: BunAotHealthRole,
  usesBunAotRuntime: boolean
): { markReady: (pid?: number) => void } {
  const startedAt = performance.now()
  const runtimeMode: BunAotHealthRuntimeMode = usesBunAotRuntime ? 'bun_aot' : 'electron_node'
  let done = false

  return {
    markReady: (pid?: number) => {
      const sink = activeSink
      const key = `${childRole}:${runtimeMode}`
      if (done || reported.has(key) || !sink?.isEnabled()) {
        return
      }
      done = true
      reported.add(key)
      const readyMs = Math.max(0, Math.round(performance.now() - startedAt))
      void (pid === undefined ? Promise.resolve(undefined) : readProcessRssMb(pid)).then(
        (rssMb) => {
          const accepted = sink.track({
            runtime_mode: runtimeMode,
            child_role: childRole,
            ready_ms: readyMs,
            ...(rssMb === undefined ? {} : { rss_mb: rssMb })
          })
          if (!accepted) {
            reported.delete(key)
          }
        }
      )
    }
  }
}

export function recordBunAotFallback(childRole: BunAotHealthRole, fallbackReason: string): void {
  const sink = activeSink
  const key = `${childRole}:fallback`
  if (reported.has(key) || !sink?.isEnabled()) {
    return
  }
  reported.add(key)
  if (
    !sink.track({
      runtime_mode: 'electron_node',
      child_role: childRole,
      fallback_reason: fallbackReason
    })
  ) {
    reported.delete(key)
  }
}

export function resetBunAotRuntimeHealthForTests(): void {
  reported.clear()
  activeSink = null
}
