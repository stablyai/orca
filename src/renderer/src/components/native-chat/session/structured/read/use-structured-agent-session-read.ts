import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useNativeChatPaneLifetimeEffect } from '../../../pane/ownership/native-chat-pane-lifetime'
import {
  hasNativeChatViewMemoryPrefix,
  NativeChatViewTabContext
} from '../../../pane/ownership/native-chat-view-memory'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { subscribeBackendReady } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { useCallback, useContext, useEffect, useMemo, useRef } from 'react'
import { notifyStructuredAttentionView } from '@/attention/agent-subject-read-actions'
import { structuredAttentionReadObservation } from '#shared/agent-session/view/structured-attention-read-observation'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { getSpeculativeStructuredAgentSessionReadOwner } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner'
import { nativeChatShowsPromptSuggestions } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { beginChatOpen } from '@/diagnostics/telemetry/open-timing'
import { useHeldReadSnapshot } from './streamed-reply-hold'
import type { StructuredAgentSessionReadSnapshot } from '@/runtime/native-chat/session-read/structured-agent-session-read-owner-contract'

function useReadOwnerSnapshot(
  sessionId: string,
  target: RuntimeClientTarget,
  mayHoldReply?: () => boolean
): {
  owner: ReturnType<typeof getSpeculativeStructuredAgentSessionReadOwner>
  snapshot: StructuredAgentSessionReadSnapshot
} {
  const owner = useMemo(
    () => getSpeculativeStructuredAgentSessionReadOwner(sessionId, target),
    [sessionId, target]
  )
  useNativeChatPaneLifetimeEffect(useCallback(() => owner.retain(), [owner]))
  const snapshot = useHeldReadSnapshot(owner, mayHoldReply)
  return { owner, snapshot }
}

export function subscribeStructuredSessionRetryNow(
  environmentId: string | null,
  retry: () => void
): () => void {
  if (environmentId) {
    return subscribeRuntimeHostContactRegained(environmentId, retry)
  }
  const stopReady = subscribeBackendReady(retry)
  const stopPort = window.api?.fs?.onPortReplaced?.(retry)
  return () => {
    stopReady()
    stopPort?.()
  }
}

export function useStructuredAgentSessionRead(args: {
  sessionId: string
  target: RuntimeClientTarget
  isVisible?: boolean
  isViewed?: boolean
  /** Draws reply and reasoning text (a transcript), so a shown window takes live text. */
  showsReplyText?: boolean
  /** Answers whether this reader may sit out a revision of reply text alone; it must be stable. */
  mayHoldReply?: () => boolean
}) {
  const { sessionId, target, isVisible = true, showsReplyText = false } = args
  const { owner, snapshot } = useReadOwnerSnapshot(sessionId, target, args.mayHoldReply)
  const tab = useContext(NativeChatViewTabContext)
  const isViewed = args.isViewed ?? isVisible
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const observationKey = structuredAttentionReadObservation(snapshot.state)
  const lastView = useRef<{ owner: typeof owner; observationKey: string } | null>(null)
  // Read at start; a change re-runs the read so the host learns whether this reader shows them.
  const showsPromptSuggestions = useAppStoreKey('settings', (settings) =>
    nativeChatShowsPromptSuggestions(settings)
  )

  useEffect(() => {
    if (isVisible) {
      const watchOpen = beginChatOpen(sessionId, owner, showsReplyText, environmentId === null)
      const deactivate = owner.activate({
        getState: useAppStore.getState,
        showsReplyText,
        hasReadingPosition: tab
          ? () => hasNativeChatViewMemoryPrefix(tab, 'reading-position:')
          : undefined,
        subscribeRetryNow: (retry) => subscribeStructuredSessionRetryNow(environmentId, retry)
      })
      if (!watchOpen) {
        return deactivate
      }
      const stopTiming = watchOpen()
      return () => {
        stopTiming()
        deactivate()
      }
    }
    return undefined
  }, [isVisible, owner, sessionId, environmentId, showsPromptSuggestions, showsReplyText, tab])
  useEffect(() => {
    // A held snapshot's cursor trails the reply text on screen.
    const observedCursor = owner.getSnapshot().state.cursor
    if (!isViewed) {
      lastView.current = null
      return
    }
    if (
      !observedCursor ||
      (lastView.current?.owner === owner && lastView.current.observationKey === observationKey)
    ) {
      return
    }
    lastView.current = { owner, observationKey }
    notifyStructuredAttentionView({
      sessionId,
      target,
      observedCursor: { ...observedCursor },
      observationKey
    })
  }, [isViewed, observationKey, owner, sessionId, snapshot.state.cursor, target])

  return {
    owner,
    state: snapshot.state,
    readCurrent: snapshot.current,
    catchUpFailed: snapshot.catchUpFailed,
    loadingOlder: snapshot.loadingOlder,
    olderHistoryGeneration: snapshot.olderHistoryGeneration,
    initialHistoryAutoLoad: snapshot.initialHistoryAutoLoad,
    loadOlder: owner.loadOlder,
    retainHistory: owner.retainHistory,
    trimHistory: owner.trimHistory,
    keepPageFrom: owner.keepPageFrom,
    providerSession: snapshot.providerSession
  }
}
