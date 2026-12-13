import { runProcess } from '@orca/process-host'
import { isTelemetryEnabled, track } from './client'

type HelperRole = 'daemon' | 'backend' | 'scanner' | 'sidecar'
type RuntimeMode = 'bun_aot' | 'electron_node'

const RSS_SAMPLE_TIMEOUT_MS = 2_000
// One sample per role and mode per app session: the dashboard compares distributions, and a
// crash-looping helper must not turn this into an event stream.
const reported = new Set<string>()

async function readRssMb(pid: number): Promise<number | undefined> {
  // Windows has no cheap per-pid RSS read; omit rss_mb there rather than spawning PowerShell.
  if (process.platform === 'win32') {
    return undefined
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
 * Times one helper from spawn to ready for `bun_aot_runtime_health`. Call this right after the
 * spawn and `markReady` when the helper reports ready. No event when telemetry is off. A declined
 * event does not consume the once-per-session slot.
 */
export function startHelperHealthProbe(
  childRole: HelperRole,
  usesBunAotRuntime: boolean
): { markReady: (pid?: number) => void } {
  const startedAt = performance.now()
  const runtimeMode: RuntimeMode = usesBunAotRuntime ? 'bun_aot' : 'electron_node'
  let done = false
  return {
    markReady: (pid) => {
      const key = `${childRole}:${runtimeMode}`
      if (done || reported.has(key) || !isTelemetryEnabled()) {
        return
      }
      done = true
      reported.add(key)
      const readyMs = Math.round(performance.now() - startedAt)
      void (pid === undefined ? Promise.resolve(undefined) : readRssMb(pid)).then((rssMb) => {
        const accepted = track('bun_aot_runtime_health', {
          runtime_mode: runtimeMode,
          child_role: childRole,
          ready_ms: readyMs,
          ...(rssMb === undefined ? {} : { rss_mb: rssMb })
        })
        // Consent can turn off during the RSS read; a rejection must not block a later restart.
        if (!accepted) {
          reported.delete(key)
        }
      })
    }
  }
}

/** For helpers that send `{ type: 'ready' }` over IPC; a numeric `pid` in it wins over the child's. */
export function watchHelperReadyMessage(
  child: { pid?: number; on: (event: 'message', listener: (message: unknown) => void) => unknown },
  probe: { markReady: (pid?: number) => void }
): void {
  child.on('message', (message) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) {
      return
    }
    if (message.type === 'ready') {
      probe.markReady('pid' in message && typeof message.pid === 'number' ? message.pid : child.pid)
    }
  })
}

export function resetHelperHealthForTests(): void {
  reported.clear()
}
