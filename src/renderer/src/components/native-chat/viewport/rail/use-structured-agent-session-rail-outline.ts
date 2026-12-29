// Fetch outlines only for visible panes with unloaded history and host support; key stale requests by epoch to avoid streaming churn, retry with backoff and fall back to loaded rows.

import { useCallback, useEffect, useState } from 'react'
import type { AgentSessionConversationOutline } from '../../../../../../shared/agent-session/view/messages/agent-session-conversation-outline'
import type { AgentJournalCursor } from '../../../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentSessionContextFloorSequence } from '../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import type { StructuredAgentSessionState } from '../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { readStructuredAgentSessionConversationOutline } from '@/runtime/native-chat/journal/structured-agent-session-journal-reads'
import type { NativeChatRailOutlineEntry } from './native-chat-message-rail-items'
import {
  selectStructuredRailOutline,
  type StructuredRailOutlineWindow
} from './structured-agent-session-rail-outline'

export const RAIL_OUTLINE_READ_RETRIES = 3
export const RAIL_OUTLINE_READ_RETRY_BASE_MS = 2_000
/** Defer cold outline reads past initial chat paint so opening a huge chat never blocks on rail history. */
const RAIL_OUTLINE_DEFER_MS = 250
const MAX_CACHED_RAIL_OUTLINES = 32

const cachedRailOutlines = new Map<string, AgentSessionConversationOutline>()

function readCachedRailOutline(key: string): AgentSessionConversationOutline | null {
  return cachedRailOutlines.get(key) ?? null
}

function rememberRailOutline(key: string, outline: AgentSessionConversationOutline): void {
  cachedRailOutlines.delete(key)
  cachedRailOutlines.set(key, outline)
  if (cachedRailOutlines.size > MAX_CACHED_RAIL_OUTLINES) {
    const oldest = cachedRailOutlines.keys().next().value
    if (oldest !== undefined) {
      cachedRailOutlines.delete(oldest)
    }
  }
}

export function useStructuredAgentSessionRailOutline({
  sessionId,
  target,
  state,
  contextFloor,
  enabled
}: {
  sessionId: string
  target: RuntimeClientTarget
  state: Pick<StructuredAgentSessionState, 'epoch' | 'items' | 'hasOlder'>
  /** The host's latest `/clear`; the transcript shows nothing before it, so neither does the rail. */
  contextFloor?: AgentJournalCursor
  enabled: boolean
}): readonly NativeChatRailOutlineEntry[] | null {
  const hostKey = target.kind === 'environment' ? target.environmentId : 'local'
  const read = useCallback(
    () => readStructuredAgentSessionConversationOutline(target, sessionId),
    [target, sessionId]
  )
  return useNativeChatRailOutline({
    chatKey: `${hostKey}:${sessionId}`,
    window: {
      epoch: state.epoch,
      oldestLoadedSequence: state.items[0]?.sequence ?? null,
      hasOlder: state.hasOlder,
      contextFloor: agentSessionContextFloorSequence(contextFloor, state.epoch)
    },
    enabled,
    read
  })
}

/** The older prompts of a chat or a room, read once its loaded rows leave some out. */
export function useNativeChatRailOutline({
  chatKey,
  window,
  enabled,
  read
}: {
  /** The chat on its host. */
  chatKey: string
  window: StructuredRailOutlineWindow
  enabled: boolean
  /** Null when the host has no such list. */
  read: () => Promise<AgentSessionConversationOutline | null>
}): readonly NativeChatRailOutlineEntry[] | null {
  const { epoch } = window
  const cacheKey = epoch !== null ? `${chatKey}:${epoch}` : null
  const [stored, setStored] = useState<{
    key: string
    outline: AgentSessionConversationOutline
  } | null>(() => {
    const cached = cacheKey !== null ? readCachedRailOutline(cacheKey) : null
    return cached && cacheKey !== null ? { key: cacheKey, outline: cached } : null
  })
  const cachedForKey = cacheKey !== null ? readCachedRailOutline(cacheKey) : null
  const current = stored && stored.key === cacheKey ? stored.outline : cachedForKey
  // Refresh LRU order on cache hit outside render.
  useEffect(() => {
    if (cacheKey !== null && cachedForKey) {
      rememberRailOutline(cacheKey, cachedForKey)
    }
  }, [cacheKey, cachedForKey])
  const view = selectStructuredRailOutline(current, window)
  const [revalidatedKey, setRevalidatedKey] = useState<string | null>(null)
  const requestKey =
    enabled &&
    cacheKey !== null &&
    (view.kind === 'stale' || (view.kind === 'fresh' && revalidatedKey !== cacheKey))
      ? cacheKey
      : null
  const [retry, setRetry] = useState<{ key: string | null; attempt: number }>({
    key: null,
    attempt: 0
  })
  const attempt = retry.key === requestKey ? retry.attempt : 0

  useEffect(() => {
    if (requestKey === null) {
      return
    }
    let cancelled = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    const deferTimer = setTimeout(() => {
      if (cancelled) {
        return
      }
      void read().then(
        (result) => {
          if (!cancelled && result) {
            const resultKey = `${chatKey}:${result.cursor.epoch}`
            if (result.humanMessagesOnly === true) {
              rememberRailOutline(resultKey, result)
            }
            if (resultKey === requestKey) {
              setStored({ key: resultKey, outline: result })
              setRevalidatedKey(resultKey)
            }
          }
        },
        () => {
          if (!cancelled && attempt < RAIL_OUTLINE_READ_RETRIES) {
            retryTimer = setTimeout(
              () => setRetry({ key: requestKey, attempt: attempt + 1 }),
              RAIL_OUTLINE_READ_RETRY_BASE_MS * 2 ** attempt
            )
          }
        }
      )
    }, RAIL_OUTLINE_DEFER_MS)
    return () => {
      cancelled = true
      clearTimeout(deferTimer)
      clearTimeout(retryTimer)
    }
  }, [attempt, chatKey, read, requestKey])

  return view.kind === 'fresh' ? view.entries : null
}
