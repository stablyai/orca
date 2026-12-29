import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'

export function placeholderTabId(key: string): string | undefined {
  if (!key.includes(':')) {
    if (key.startsWith('shell-')) {
      return key.slice('shell-'.length)
    }
    if (key.startsWith('launch-')) {
      return key.slice('launch-'.length)
    }
  }
  return undefined
}

/** A question counts as running, and so do agents this one started. */
export function isThreadRunning(
  projection: Pick<AgentStatusProjection, 'row' | 'display' | 'titleKeys' | 'tabKeys'>,
  paneKey: string,
  visit?: (key: string) => void
): boolean {
  visit?.(paneKey)
  const root = projection.row(paneKey)?.state
  if (root === 'working' || root === 'blocked' || root === 'waiting') {
    return true
  }
  // A tab without a unique title pane stands for all its splits.
  const tabId = placeholderTabId(paneKey)
  const children = tabId
    ? [...projection.titleKeys(tabId), ...projection.tabKeys(tabId)]
    : projection.display.children(paneKey).keys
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
