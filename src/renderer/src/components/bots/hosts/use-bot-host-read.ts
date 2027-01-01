import { usePairedActivityRefresh } from '../work/use-paired-activity-refresh'
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import {
  subscribeAppStoreKeys,
  useAppStoreEntry,
  useAppStoreKeyWhen
} from '@/store/use-app-store-keys'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { botRefKey, botTarget, type BotRef } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { noteRelayedHostCatchUp } from '@/runtime/rpc/calls/runtime-rpc-background-read'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { findFolderWorkspaceRecord } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  AUTOMATIONS_CHANGED_EVENT,
  automationsChangedWindowDetail
} from '@/components/automations/events/automations-changed-window-event'
import type { Bot } from '#shared/bot-types'
import type { BotChangeKind, BotChangeScope } from '#shared/bots/core/bot-change-scope'
import type { BotHostRead } from './bot-host-read-store'
import {
  onBotDocumentVisibilityChange,
  onBotSystemResumed,
  onBotWindowFocus
} from '@/lib/bot-visibility-listener'

export {
  createBotHostRead,
  type BotHostRead,
  type BotHostReadState,
  type BotReadSettled
} from './bot-host-read-store'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** The changes the store sees first: a read of none of them (items) re-reads on its host's notices only. */
const CHAT_KINDS: readonly BotChangeKind[] = ['chats', 'status', 'threads']

type AutomationsChangedSub = {
  environmentId: string | null
  reload: () => void
}
const automationsChangedSubs = new Set<AutomationsChangedSub>()

function dispatchAutomationsChanged(event: Event): void {
  const environmentId = automationsChangedWindowDetail(event).environmentId ?? null
  for (const sub of Array.from(automationsChangedSubs)) {
    if (!automationsChangedSubs.has(sub) || sub.environmentId !== environmentId) {
      continue
    }
    try {
      sub.reload()
    } catch (error) {
      console.error('[bots] automations-changed listener failed:', error)
    }
  }
}

function onAutomationsChangedForEnvironment(
  environmentId: string | null,
  reload: () => void
): () => void {
  const sub: AutomationsChangedSub = { environmentId, reload }
  if (automationsChangedSubs.size === 0) {
    window.addEventListener(AUTOMATIONS_CHANGED_EVENT, dispatchAutomationsChanged)
  }
  automationsChangedSubs.add(sub)
  return () => {
    if (automationsChangedSubs.delete(sub) && automationsChangedSubs.size === 0) {
      window.removeEventListener(AUTOMATIONS_CHANGED_EVENT, dispatchAutomationsChanged)
    }
  }
}

// A host read follows live thread links even when its view retains a tab snapshot.
function subscribeToFolders(listener: () => void): () => void {
  return subscribeAppStoreKeys(['folderWorkspaces'], listener)
}

const externalConversationsKeys = new WeakMap<
  NonNullable<FolderWorkspace['externalConversations']>,
  string
>()

function externalConversationsKey(links: FolderWorkspace['externalConversations']): string {
  if (!links || links.length === 0) {
    return ''
  }
  const cached = externalConversationsKeys.get(links)
  if (cached !== undefined) {
    return cached
  }
  const key = links.map((link) => link.sessionId ?? link.paneKey).join('|')
  externalConversationsKeys.set(links, key)
  return key
}

/** The read's latest value for the bot, re-read whenever its chats, threads, Home chat or work change;
 *  null until the first read lands, or with no bot. `select` (stable) picks what the caller observes,
 *  so a change outside it renders nothing. `rereadHeld` false: a value another surface holds and has
 *  landed, or is reading, is taken as is (that surface follows the bot's notices); only notices re-read it. */
export function useBotHostRead<T, S = T>(
  read: BotHostRead<T>,
  bot: Bot | null,
  select?: (value: T) => S,
  kinds?: readonly BotChangeKind[],
  rereadHeld = true,
  revalidateOnReturnMs?: number
): S | null {
  const observedKinds = kinds ?? read.kinds
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const key = bot ? botRefKey(bot) : null
  const workspaceId = bot ? folderWorkspaceKey(bot.folderWorkspaceId) : null
  const chatSessionId = bot?.chatSessionId ?? null
  const statusPaneKey = useMemo(
    () => (chatSessionId ? chatPaneKey(chatSessionId) : null),
    [chatSessionId]
  )
  // A new chat, thread or turn of the Home chat re-reads at once, for a read that shows them.
  const followsChats = read.kinds.some((kind) => CHAT_KINDS.includes(kind))
  const chatsKey = useAppStoreEntry(
    'unifiedTabsByWorktree',
    followsChats ? workspaceId : null,
    (tabs) =>
      tabs
        ?.flatMap((tab) => (tab.contentType === 'agent-session' ? [tab.entityId] : []))
        .join('|') ?? ''
  )
  const folderWorkspaceId = followsChats ? bot?.folderWorkspaceId : undefined
  const readThreads = (folders: readonly FolderWorkspace[]): string =>
    folderWorkspaceId
      ? externalConversationsKey(
          findFolderWorkspaceRecord(folders, folderWorkspaceId)?.externalConversations
        )
      : ''
  const threadsKey = useSyncExternalStore(
    folderWorkspaceId ? subscribeToFolders : subscribeToNothing,
    () => readThreads(selectFolderWorkspaces(useAppStore.getState())),
    () => readThreads(selectFolderWorkspaces(useAppStore.getInitialState()))
  )
  const chatState = useAppStoreKeyWhen(
    followsChats && statusPaneKey !== null,
    'agentStatusByPaneKey',
    (statuses) => (statusPaneKey ? statuses.get(statusPaneKey)?.state : undefined),
    undefined
  )
  const subscribe = useCallback(
    (listener: () => void) =>
      botId && hostId ? read.subscribe({ hostId, id: botId }, listener) : subscribeToNothing(),
    [read, botId, hostId]
  )
  const getSnapshot = useCallback((): S | null => {
    const value = key ? read.snapshot(key) : null
    if (value === null) {
      return null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no `select`, S is T.
    return select ? select(value) : (value as unknown as S)
  }, [read, key, select])
  const value = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  useEffect(() => {
    if (!botId || !hostId) {
      return
    }
    const ref = { hostId, id: botId }
    const key = botRefKey(ref)
    if (rereadHeld || !(read.landed(key) || read.reading(key))) {
      read.request(ref)
    }
    // Only a read that shows automations re-reads for their runs (the Items list doesn't).
    if (!read.kinds.includes('automations')) {
      return
    }
    const environmentId = runtimeTargetEnvironmentId(botTarget(ref))
    return onAutomationsChangedForEnvironment(environmentId, () => read.request(ref))
  }, [read, botId, hostId, chatsKey, threadsKey, chatState, rereadHeld])

  // The host says when the bot's work changes; a hidden window reads once it shows again.
  useEffect(() => {
    if (!botId || !hostId) {
      return
    }
    const ref = { hostId, id: botId }
    return watchBotHostRead(read, ref, observedKinds, revalidateOnReturnMs)
  }, [read, botId, hostId, observedKinds, revalidateOnReturnMs])

  const refresh = useCallback(() => {
    if (botId && hostId) {
      // A timer's re-read, not a person's: it goes out background, so it never keeps an idle host
      // awake. A gesture on that host still counts.
      const environmentId = runtimeTargetEnvironmentId(botTarget({ hostId }))
      if (environmentId) {
        noteRelayedHostCatchUp(environmentId)
      }
      read.request({ hostId, id: botId }, 'poll')
    }
  }, [read, botId, hostId])
  usePairedActivityRefresh(rereadHeld && (bot?.handedPairedWorkspaces?.length ?? 0) > 0, refresh)

  return value
}

export function watchBotHostRead<T>(
  read: BotHostRead<T>,
  ref: BotRef,
  observedKinds: readonly BotChangeKind[] = read.kinds,
  revalidateOnReturn?: number | 'failed'
): () => void {
  const { id: botId, hostId } = ref
  const entryKey = botRefKey(ref)
  const onChanged = (_host: unknown, scope: BotChangeScope | undefined): void => {
    const parts = read.partsOf(scope, ref)
    if (document.visibilityState === 'visible') {
      if (parts === null && read.isBackgroundNotice?.(scope)) {
        read.request(ref, null, { background: true })
      } else {
        read.request(ref, parts)
      }
    } else {
      read.noteMissed(ref, parts)
    }
  }
  const watchReturn =
    revalidateOnReturn === 'failed' ||
    (hostId !== LOCAL_EXECUTION_HOST_ID && revalidateOnReturn !== undefined)
  const onReturn = (): void => {
    if (document.visibilityState !== 'visible') {
      return
    }
    const age = Date.now() - read.lastLandedAt(entryKey)
    if (
      read.hasMissed(entryKey) ||
      (watchReturn &&
        readBotHostState(hostId) === 'live' &&
        !read.reading(entryKey) &&
        (read.refreshFailed(entryKey) ||
          (revalidateOnReturn === 'failed'
            ? read.state(entryKey) === 'failed'
            : age < 0 || age >= revalidateOnReturn)))
    ) {
      read.request(ref, 'background')
    }
  }
  // Only a change to this bot of a kind the read shows; an older host's notice names none and counts.
  const stopListening = onBotsChanged(onChanged, hostId, { botId, kinds: observedKinds })
  const stopVisibility = onBotDocumentVisibilityChange(onReturn)
  const stopFocus = watchReturn ? onBotWindowFocus(onReturn) : undefined
  const stopResume = watchReturn ? onBotSystemResumed(onReturn) : undefined
  return () => {
    stopListening()
    stopVisibility()
    stopFocus?.()
    stopResume?.()
  }
}
