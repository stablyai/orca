const DEFAULT_KEEPALIVE_INTERVAL_MS = 15_000

// Tests override the interval to avoid the full 15-second wait; 0 disables keepalives.
function resolveKeepaliveIntervalMs(): number | null {
  const raw = process.env.ORCA_KEEPALIVE_INTERVAL_MS ?? process.env.ORCA_HEARTBEAT_INTERVAL_MS
  const trimmed = raw?.trim()
  if (!trimmed) {
    return DEFAULT_KEEPALIVE_INTERVAL_MS
  }
  const parsed = Number(trimmed)
  if (parsed === 0) {
    return null
  }
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_KEEPALIVE_INTERVAL_MS
  }
  return parsed
}

export function startCheckKeepalive(deadlineMs: number | undefined): () => void {
  const intervalMs = resolveKeepaliveIntervalMs()
  if (intervalMs === null) {
    return () => {}
  }
  const startedAt = Date.now()
  const interval = setInterval(() => {
    const payload = {
      _keepalive: true,
      // Preserve the old marker for scripts migrating to _keepalive.
      _heartbeat: true,
      elapsedMs: Date.now() - startedAt,
      deadlineMs: deadlineMs ?? null
    }
    process.stderr.write(`${JSON.stringify(payload)}\n`)
  }, intervalMs)
  if (typeof interval.unref === 'function') {
    interval.unref()
  }
  return () => clearInterval(interval)
}
