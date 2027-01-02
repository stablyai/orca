import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { resolveStructuredAgentSessionOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { StructuredTab } from '@/runtime/native-chat/tab-inventory/structured-agent-session-tabs'
import { createAttentionTabsSelector } from './structured-attention-tabs'
import { createStructuredAttentionWatcher } from './structured-attention-watcher'
import {
  readBotBackgroundSessionTabs,
  subscribeBotBackgroundSessionTabs
} from '../../../bots/chats/bot-background-sessions'
import { useSharedBotTablessAttention } from './shared-bot-tabless-attention'

export function StructuredAgentSessionAttentionBridge(): React.JSX.Element | null {
  const [selectTabs] = useState(createAttentionTabsSelector)
  const tabs = useAppStoreKey('unifiedTabsByWorktree', selectTabs)
  const background = useSyncExternalStore(
    subscribeBotBackgroundSessionTabs,
    readBotBackgroundSessionTabs,
    readBotBackgroundSessionTabs
  )
  const sessions = useMemo(() => {
    // A tab and a bot's background session can share one read capture.
    const seen = new Set<string>()
    return [...tabs, ...background].filter((tab) => {
      if (seen.has(tab.entityId)) {
        return false
      }
      seen.add(tab.entityId)
      return true
    })
  }, [tabs, background])
  useSharedBotTablessAttention()
  return sessions.length ? <SessionAttentionTargets sessions={sessions} /> : null
}

/** Attention needs each open tab’s surface and liveness, and reading it retires its host-pushed phone alerts. */
function SessionAttentionTargets({ sessions }: { sessions: readonly StructuredTab[] }): null {
  const unstamped = useMemo(
    () => [
      ...new Set(sessions.filter((tab) => tab.executionHostId == null).map((tab) => tab.worktreeId))
    ],
    [sessions]
  )
  const owners = useLegacyOwners(unstamped)
  const [watcher] = useState(createStructuredAttentionWatcher)
  useEffect(() => {
    watcher.update(
      sessions.map((tab) => ({
        tab,
        owner: tab.executionHostId ?? owners?.get(tab.worktreeId) ?? null
      }))
    )
  }, [watcher, sessions, owners])
  useEffect(() => () => watcher.stop(), [watcher])
  return null
}

// Pass only IDs. The store's subscription can outlive the tabs it first resolved.
function useLegacyOwners(
  ids: readonly string[]
): ReadonlyMap<string, ExecutionHostId | null> | null {
  return useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) =>
      ids.length === 0
        ? null
        : new Map(ids.map((id) => [id, resolveStructuredAgentSessionOwner(state, id)] as const))
    )
  )
}
