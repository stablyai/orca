import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'

/** A question counts as running, and so do agents this one started. */
export function isThreadRunning(
  projection: Pick<AgentStatusProjection, 'row' | 'display'>,
  paneKey: string
): boolean {
  const seen = new Set<string>()
  const pending = [paneKey]
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const state = projection.row(key)?.state
    if (state === 'working' || state === 'blocked' || state === 'waiting') {
      return true
    }
    pending.push(...projection.display.children(key).keys)
  }
  return false
}
