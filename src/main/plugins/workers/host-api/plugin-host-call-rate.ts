import { PluginHostCallError } from './plugin-host-call-scope'

const WINDOW_MS = 60_000

/** At most `limit` calls a minute from each plugin; one more gets `rate_limited`. */
export function createPluginCallRate(limit: number, now: () => number = Date.now) {
  const recent = new Map<string, number[]>()
  return (pluginId: string): void => {
    const at = now()
    const calls = (recent.get(pluginId) ?? []).filter((time) => at - time < WINDOW_MS)
    recent.set(pluginId, calls)
    const [oldest] = calls
    if (oldest !== undefined && calls.length >= limit) {
      throw new PluginHostCallError(
        'rate_limited',
        `at most ${limit} of these calls a minute`,
        WINDOW_MS - (at - oldest)
      )
    }
    calls.push(at)
  }
}
