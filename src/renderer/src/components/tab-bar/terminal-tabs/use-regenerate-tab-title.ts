import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { regenerateStructuredAgentSessionNameOutcome } from '@/runtime/native-chat/naming/structured-agent-session-name-regeneration'
import {
  clearLegacyStructuredChatCustomLabel,
  restoreLegacyStructuredChatCustomLabel
} from '@/runtime/native-chat/naming/structured-chat-rename'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

type RegenerateTabTitleState = {
  regenerating: boolean
  disabled: boolean
  onSelect: () => void
}

/** Right-click Regenerate Title controls for a closable native chat tab on a capable host. */
export function useRegenerateTabTitle(args: {
  open: boolean
  closable: boolean
  tabId: string
  worktreeId: string
  executionHostId: string | undefined
  sessionId: string | undefined
}): RegenerateTabTitleState | null {
  const { open, closable, tabId, worktreeId, executionHostId, sessionId } = args
  const t = useTranslate()
  const active = open && closable && sessionId !== undefined
  const target = useMemo(
    () => (active ? structuredAgentSessionTargetForHost(executionHostId) : null),
    [active, executionHostId]
  )
  const support = useStructuredAgentSessionHostCapabilityState(
    target,
    STRUCTURED_AGENT_SESSION_REGENERATE_NAME_RUNTIME_CAPABILITY,
    true
  )
  const feed = useMemo(
    () => (target ? getStructuredAgentSessionStatusFeed(target) : null),
    [target]
  )
  useEffect(() => feed?.activate(), [feed])
  const subscribe = useCallback(
    (listener: () => void) =>
      feed && sessionId ? feed.subscribeSession(sessionId, listener) : subscribeToNothing(),
    [feed, sessionId]
  )
  const regenerating = useSyncExternalStore(
    subscribe,
    () => (sessionId ? feed?.getNamingActive(sessionId) === true : false),
    () => false
  )
  const empty = useSyncExternalStore(
    subscribe,
    () => {
      if (!sessionId || !feed) {
        return false
      }
      const summary = feed.getSnapshot().get(sessionId)
      if (summary?.status === null) {
        return true
      }
      const note = feed.getNamingSnapshot().get(sessionId)
      return note?.unused === true || (note?.noPrompt === true && summary === undefined)
    },
    () => false
  )
  const onSelect = useCallback(() => {
    if (!target || !sessionId || support !== 'supported' || regenerating || empty) {
      return
    }
    const storedCustomLabel =
      useAppStore.getState().unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.id === tabId)
        ?.customLabel ?? null
    const wasUserNamed = feed?.getNamingSnapshot().get(sessionId)?.conversationNameSource === 'user'
    const failedMessage = t(
      'components.tab.bar.SortableTabContextMenu.regenerateTitleFailed',
      "Couldn't regenerate tab title"
    )
    void (async () => {
      // Clear any stale legacy alias before regenerating so a refused clear cannot leave it behind to overwrite the new title.
      if (storedCustomLabel) {
        const cleared = await clearLegacyStructuredChatCustomLabel(
          useAppStore.getState,
          worktreeId,
          tabId,
          storedCustomLabel,
          target
        )
        if (!cleared) {
          toast.error(failedMessage)
          return
        }
      }
      const outcome = await regenerateStructuredAgentSessionNameOutcome(target, sessionId)
      if (outcome !== 'accepted') {
        // Restore only on explicit host refusal; on transport error the host may still be regenerating.
        if (
          outcome === 'refused' &&
          storedCustomLabel &&
          !wasUserNamed &&
          feed?.getNamingSnapshot().get(sessionId)?.conversationNameSource !== 'user'
        ) {
          void restoreLegacyStructuredChatCustomLabel(
            useAppStore.getState,
            worktreeId,
            tabId,
            storedCustomLabel,
            target
          )
        }
        toast.error(failedMessage)
      }
    })()
  }, [empty, feed, regenerating, sessionId, support, t, tabId, target, worktreeId])

  if (!active || !target || support !== 'supported') {
    return null
  }
  return {
    regenerating,
    disabled: regenerating || empty,
    onSelect
  }
}
