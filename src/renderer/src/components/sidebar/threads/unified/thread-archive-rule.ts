import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'

/** A question counts as running, and so do agents this one started. */
export function isThreadRunning(
  projection: Pick<AgentStatusProjection, 'row' | 'display'>,
  paneKey: string,
  visit?: (key: string) => void
): boolean {
  visit?.(paneKey)
  const root = projection.row(paneKey)?.state
  if (root === 'working' || root === 'blocked' || root === 'waiting') {
    return true
  }
  const children = projection.display.children(paneKey).keys
  if (children.length === 0) {
    return false
  }
  const seen = new Set([paneKey])
  const pending = [...children]
  for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    visit?.(key)
    const state = projection.row(key)?.state
    if (state === 'working' || state === 'blocked' || state === 'waiting') {
      return true
    }
    pending.push(...projection.display.children(key).keys)
  }
  return false
}
