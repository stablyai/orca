import { ownerInputs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tab-owner-cache'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { getStructuredAgentSessionTabs } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import {
  sameStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerInputs,
  structuredAgentSessionTargetForHost
} from '../session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '../status/structured-agent-session-status-feed'
import {
  resolveStructuredChatTabName,
  type StructuredChatTabName,
  type StructuredChatTabNames
} from './structured-chat-tab-name'
import { isUnifiedTabOwnedByWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '#shared/worktree/types'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type NamingFeedStamp = { feed: unknown; revision: number }

const listeners = new Set<() => void>()
let snapshot: StructuredChatTabNames = new Map()
let inputs: unknown[] = []
let namingStates = new Map<ExecutionHostId, NamingFeedStamp>()
let stopObserving: (() => void) | undefined

function namingStatesMatchLive(): boolean {
  for (const [owner, stamp] of namingStates) {
    const target = structuredAgentSessionTargetForHost(owner)
    if (!target) {
      return false
    }
    const feed = getStructuredAgentSessionStatusFeed(target)
    if (feed !== stamp.feed || feed.getNamingRevision() !== stamp.revision) {
      return false
    }
  }
  return true
}

let unstampedCheck: { chats: readonly Tab[]; found: boolean } | undefined

/** A chat names its own host unless it predates that stamp; only then can the workspace rows matter. */
function hasUnstampedChat(chats: readonly Tab[]): boolean {
  if (unstampedCheck?.chats !== chats) {
    unstampedCheck = { chats, found: chats.some((tab) => !tab.executionHostId) }
  }
  return unstampedCheck.found
}

export function getStructuredChatTabNames(): StructuredChatTabNames {
  const state = useAppStore.getState()
  // The chat list keeps its identity across terminal title and focus writes, so those skip the rescan.
  const chats = getStructuredAgentSessionTabs(state.unifiedTabsByWorktree)
  const nextInputs = hasUnstampedChat(chats)
    ? [chats, ...structuredAgentSessionOwnerInputs(state)]
    : [chats]
  if (shallow(inputs, nextInputs) && namingStatesMatchLive()) {
    return snapshot
  }
  const nextStates = new Map<ExecutionHostId, NamingFeedStamp>()
  const next = new Map(
    chats.map((tab) => {
      const value = resolveStructuredChatTabName(tab, state)
      const target = structuredAgentSessionTargetForHost(value.owner)
      if (value.owner && target) {
        const feed = getStructuredAgentSessionStatusFeed(target)
        nextStates.set(value.owner, { feed, revision: feed.getNamingRevision() })
      }
      return [tab, value] as const
    })
  )
  inputs = nextInputs
  namingStates = nextStates
  if (
    next.size !== snapshot.size ||
    [...next].some(([tab, value]) => {
      const previous = snapshot.get(tab)
      return (
        !previous ||
        previous.owner !== value.owner ||
        previous.sessionId !== value.sessionId ||
        previous.savedName !== value.savedName
      )
    })
  ) {
    snapshot = next
  }
  return snapshot
}

function observe(): () => void {
  const feeds = new Map<ExecutionHostId, () => void>()
  let published = getStructuredChatTabNames()
  const notice = () => {
    const next = getStructuredChatTabNames()
    if (published !== next) {
      published = next
      listeners.forEach((listener) => listener())
    }
  }
  let reconciled: StructuredChatTabNames | undefined
  const reconcile = () => {
    const names = getStructuredChatTabNames()
    if (names === reconciled) {
      notice()
      return
    }
    reconciled = names
    const owners = new Set([...names.values()].map((value) => value.owner))
    for (const [owner, stop] of feeds) {
      if (!owners.has(owner)) {
        stop()
        feeds.delete(owner)
      }
    }
    for (const owner of owners) {
      const target = structuredAgentSessionTargetForHost(owner)
      if (!owner || !target || feeds.has(owner)) {
        continue
      }
      const feed = getStructuredAgentSessionStatusFeed(target)
      let revision = feed.getNamingRevision()
      const stop = feed.subscribe(() => {
        const next = feed.getNamingRevision()
        if (revision !== next) {
          revision = next
          notice()
        }
      })
      const deactivate = feed.activate()
      feeds.set(owner, () => {
        stop()
        deactivate()
      })
    }
    notice()
  }
  const stopStore = useAppStore.subscribeKeys(ownerInputs, (state, previous) => {
    if (
      state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
      !sameStructuredAgentSessionOwnerInputs(state, previous)
    ) {
      reconcile()
    }
  })
  reconcile()
  return () => {
    stopStore()
    feeds.forEach((stop) => stop())
  }
}

export function subscribeStructuredChatTabNames(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    stopObserving = observe()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopObserving?.()
      stopObserving = undefined
    }
  }
}

type ScopedWorktree = Pick<Worktree, 'hostId' | 'id' | 'runtimeOwnerEnvironmentId'>
type ChatNameEntry = readonly [Tab, StructuredChatTabName]

const NO_AMBIGUOUS_WORKTREES: ReadonlySet<string> = new Set()
const NO_CHAT_NAME_ENTRIES: readonly ChatNameEntry[] = []
// Grouped once per published map, so a scoped read touches only its own workspace's chats.
const entriesByWorktreeByNames = new WeakMap<
  StructuredChatTabNames,
  ReadonlyMap<string, readonly ChatNameEntry[]>
>()

function worktreeChatNameEntries(
  names: StructuredChatTabNames,
  worktree: ScopedWorktree
): ChatNameEntry[] {
  let byWorktree = entriesByWorktreeByNames.get(names)
  if (!byWorktree) {
    const grouped = new Map<string, ChatNameEntry[]>()
    for (const entry of names) {
      const bucket = grouped.get(entry[0].worktreeId)
      if (bucket) {
        bucket.push(entry)
      } else {
        grouped.set(entry[0].worktreeId, [entry])
      }
    }
    byWorktree = grouped
    entriesByWorktreeByNames.set(names, byWorktree)
  }
  // Why the builder's ownership check: a same-id workspace on another host is not this one.
  return (byWorktree.get(worktree.id) ?? NO_CHAT_NAME_ENTRIES).filter(([tab]) =>
    isUnifiedTabOwnedByWorktree(tab, worktree, NO_AMBIGUOUS_WORKTREES)
  )
}

/** One workspace's chat names: a name arriving for another workspace's chat neither re-renders
 *  the caller nor changes the returned map. `tabsKey` is that workspace's tab list, whose identity
 *  changes whenever the map's tab keys do. */
export function useWorktreeStructuredChatTabNames(
  worktree: ScopedWorktree | null,
  tabsKey: unknown,
  enabled: boolean
): StructuredChatTabNames {
  const signature = useAppViewExternalStore(
    enabled && worktree ? subscribeStructuredChatTabNames : subscribeToNothing,
    () =>
      enabled && worktree
        ? JSON.stringify(
            worktreeChatNameEntries(getStructuredChatTabNames(), worktree).map(([tab, value]) => [
              tab.id,
              value.savedName
            ])
          )
        : ''
  )
  return useMemo(
    () => new Map(worktree ? worktreeChatNameEntries(getStructuredChatTabNames(), worktree) : []),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- signature and tabsKey are what change the scoped names.
    [signature, tabsKey, worktree?.id, worktree?.hostId, worktree?.runtimeOwnerEnvironmentId]
  )
}

export function useStructuredChatTabNames(): StructuredChatTabNames {
  return useAppViewExternalStore(
    subscribeStructuredChatTabNames,
    getStructuredChatTabNames,
    getStructuredChatTabNames
  )
}
