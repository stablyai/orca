import { shallow } from '@/store/shallow'
import {
  getStructuredAgentSessionTabs,
  type StructuredTab
} from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'

function sameAttentionTab(previous: StructuredTab, current: StructuredTab): boolean {
  if (previous === current) {
    return true
  }
  if (previous.id !== current.id) {
    return false
  }
  const { lastFocusedAt: _before, ...before } = previous
  const { lastFocusedAt: _after, ...after } = current
  return shallow(before, after)
}

// Focusing a chat changes its timestamp without changing its notification target.
export function createAttentionTabsSelector(): typeof getStructuredAgentSessionTabs {
  // Keep the same target if closing another tab shifts a focused tab to a new slot.
  const focusTargets = new WeakMap<StructuredTab, StructuredTab>()
  let source: readonly StructuredTab[] = []
  let targets = source
  return (byWorktree) => {
    const tabs = getStructuredAgentSessionTabs(byWorktree)
    if (tabs === source) {
      return targets
    }
    let next = tabs.length === source.length ? null : targets.slice(0, tabs.length)
    for (let index = 0; index < tabs.length; index++) {
      const tab = tabs[index]!
      if (source[index] === tab) {
        continue
      }
      const previous = targets[index]
      if (previous && sameAttentionTab(previous, tab)) {
        focusTargets.set(tab, previous)
        continue
      }
      next ??= targets.slice()
      next[index] = focusTargets.get(tab) ?? tab
    }
    source = tabs
    targets = next ?? targets
    return targets
  }
}
