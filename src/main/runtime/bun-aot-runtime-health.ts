import { performance } from 'node:perf_hooks'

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

let activeSink: BunAotRuntimeHealthSink | null = null
const reported = new Set<string>()

export function setBunAotRuntimeHealthSink(sink: BunAotRuntimeHealthSink | null): void {
  activeSink = sink
}

/**
 * Times a desktop helper from spawn to ready and emits `bun_aot_runtime_health` once per
 * `(child_role, runtime_mode)` per session when telemetry is enabled.
 */
export function startBunAotHelperHealthProbe(
  childRole: BunAotHealthRole,
  usesBunAotRuntime: boolean
): { markReady: (message: object | null) => void } {
  const startedAt = performance.now()
  const runtimeMode: BunAotHealthRuntimeMode = usesBunAotRuntime ? 'bun_aot' : 'electron_node'
  let done = false

  return {
    markReady: (message: object | null) => {
      const sink = activeSink
      const key = `${childRole}:${runtimeMode}`
      if (done || reported.has(key) || !sink?.isEnabled()) {
        return
      }
      done = true
      reported.add(key)
      const readyMs = Math.max(0, Math.round(performance.now() - startedAt))
      const rssMb = message && 'readyRssMb' in message ? message.readyRssMb : undefined
      queueMicrotask(() => {
        const accepted = sink.track({
          runtime_mode: runtimeMode,
          child_role: childRole,
          ready_ms: readyMs,
          ...(typeof rssMb === 'number' && Number.isSafeInteger(rssMb) && rssMb > 0
            ? { rss_mb: rssMb }
            : {})
        })
        if (!accepted) {
          reported.delete(key)
        }
      })
    }
  }
}

export function resetBunAotRuntimeHealthForTests(): void {
  reported.clear()
  activeSink = null
}
