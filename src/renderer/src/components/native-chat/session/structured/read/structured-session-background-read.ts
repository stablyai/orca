import { startHostJournalPrefetch } from './structured-host-journal-prefetch'
import {
  withBotSessions,
  subscribeBotBackgroundSessionTabs
} from '../../../../bots/bot-background-sessions'
import {
  createTabOwnerCache,
  ownerInputs,
  ownerInputChanged
} from '../../status/structured-agent-session-tab-owner-cache'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { useAppStore } from '@/store'
import { getStructuredAgentSessionReadOwner } from './structured-agent-session-read-owner'

// Spread restored chats over idle turns so the foreground read can use the connection first.
export function startBackgroundSessionReaders() {
  const pending = new Map<string, () => void>()
  const active = new Map<string, () => void>()
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule(): void {
    if (timer !== undefined || !pending.size) {
      return
    }
    timer = setTimeout(() => {
      timer = undefined
      const next = pending.entries().next().value
      if (next) {
        pending.delete(next[0])
        next[1]()
      }
      schedule()
    }, 250)
  }
  let previousTabs: ReturnType<typeof withBotSessions> | undefined
  const ownerForTab = createTabOwnerCache()
  function reconcile(ownersChanged = false): void {
    const state = useAppStore.getState()
    const tabs = withBotSessions(state.unifiedTabsByWorktree)
    if (tabs === previousTabs && !ownersChanged) {
      return
    }
    previousTabs = tabs
    const present = new Set<string>()
    for (const tab of tabs) {
      const host = ownerForTab(state, tab)
      const target = structuredAgentSessionTargetForHost(host)
      if (!target) {
        continue
      }
      const sessionId = tab.entityId
      const member = JSON.stringify([host, tab.worktreeId, sessionId])
      present.add(member)
      if (pending.has(member) || active.has(member)) {
        continue
      }
      pending.set(member, () => {
        const owner = getStructuredAgentSessionReadOwner(sessionId, target)
        active.set(
          member,
          owner.activate({
            background: true,
            getState: useAppStore.getState,
            subscribeRetryNow: (retry) =>
              target.kind === 'environment'
                ? subscribeRuntimeHostContactRegained(target.environmentId, retry)
                : () => {}
          })
        )
      })
    }
    for (const key of pending.keys()) {
      if (!present.has(key)) {
        pending.delete(key)
      }
    }
    for (const [key, release] of active) {
      if (!present.has(key)) {
        active.delete(key)
        release()
      }
    }
    schedule()
  }
  const unsubscribeBots = subscribeBotBackgroundSessionTabs(() => reconcile())
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    const ownersChanged = ownerInputs.some((key) => ownerInputChanged(state, previous, key))
    if (ownersChanged || state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
      reconcile(ownersChanged)
    }
  })
  reconcile()
  const stopHosts = startHostJournalPrefetch((host, project, sessionId) => {
    const key = JSON.stringify([host, project, sessionId])
    return pending.has(key) || active.has(key)
  })
  return () => {
    stopHosts()
    unsubscribe()
    unsubscribeBots()
    clearTimeout(timer)
    pending.clear()
    active.forEach((release) => release())
    active.clear()
  }
}
