import { restorePersistedStructuredLaunchState } from '@/lib/agent-session/launch/structured-agent-session-launch-reload'
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  getStructuredAgentSessionLaunchSelection,
  type StructuredLaunchSelection
} from '../../../lib/agent-session/launch/structured-agent-session-launch-options'
import {
  useStructuredAgentSessionLaunchFailure,
  useStructuredAgentSessionLaunchLifecycle
} from '@/lib/agent-session/launch/structured-agent-session-launch-registry'
import {
  subscribeStructuredAgentLaunchStatus,
  getStructuredLaunchStateBySessionId
} from '@/lib/agent-session/launch/structured-agent-session-launch-state-store'
import {
  structuredAgentSessionLaunchHasRetainedInput,
  structuredAgentSessionLaunchRestored,
  getStructuredAgentSessionLaunchResumes
} from '@/lib/agent-session/launch/structured-agent-session-launch-input'
import {
  relaunchFailedStructuredAgentSessionWithMessage,
  sendMessageToStartingStructuredAgentSession
} from '../../../lib/agent-session/launch/structured-agent-session-launch-message'
import {
  relaunchFailedStructuredAgentSessionForMessage,
  retryStructuredAgentSessionLaunch
} from '@/lib/agent-session/launch/structured-agent-session-launch'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'

export type StructuredAgentSessionLaunchView = {
  kind: 'new' | 'resume'
  /** Launched before a restart or reload, so a new chat may already hold a conversation. */
  restored?: true
  /** Agent this launch view was created for. */
  agent?: string
  /** The encoded selection the launch seeded, shown until the host names the model. */
  seedOptions?: Readonly<Record<string, string>>
  explicitOptions?: Readonly<Record<string, string>>
  /** The model choice kept for the picker and legacy sends after launch cleanup. */
  publishedPick?: Readonly<Record<string, string>>
  /** Where the chat runs; its own config may replace the listed default. */
  worktree?: string
  /** Its paired server has not said what create seeds yet; picks wait for it. */
  seedPending?: true
}

function useLaunchView(
  sessionId: string,
  worktreeId: string | null | undefined,
  launching: boolean
): StructuredAgentSessionLaunchView | undefined {
  const owner = useMemo(() => {
    type Snapshot = StructuredLaunchSelection &
      Pick<StructuredAgentSessionLaunchView, 'publishedPick'>
    let snapshot: Snapshot | null = getStructuredAgentSessionLaunchSelection(sessionId)
    const read = () => {
      const current = getStructuredAgentSessionLaunchSelection(sessionId)
      if (current) {
        snapshot = current
      } else if (snapshot && !snapshot.seedPending) {
        snapshot = {
          ...(snapshot.agent ? { agent: snapshot.agent } : {}),
          seed: snapshot.seed,
          ...(snapshot.explicit?.model ? { publishedPick: snapshot.explicit } : {}),
          seedPending: true
        }
      }
      return snapshot
    }
    return {
      read,
      subscribe: (notify: () => void) =>
        subscribeStructuredAgentLaunchStatus(() => {
          // Capture accepted picks even if retirement precedes React rendering.
          read()
          notify()
        })
    }
  }, [sessionId])
  const selection = useSyncExternalStore(owner.subscribe, owner.read, () => null)
  const readIntent = (): {
    sessionId: string
    kind: StructuredAgentSessionLaunchView['kind'] | null
    restored: boolean
  } => ({
    sessionId,
    kind: launching ? (getStructuredAgentSessionLaunchResumes(sessionId) ? 'resume' : 'new') : null,
    restored: launching && structuredAgentSessionLaunchRestored(sessionId)
  })
  const [intent, setIntent] = useState(readIntent)
  if (intent.sessionId !== sessionId) {
    setIntent(readIntent())
  }
  const seedPending = launching && (!selection || selection.seedPending === true)
  return useMemo(
    () =>
      intent.kind
        ? {
            kind: intent.kind,
            ...(intent.restored ? { restored: true as const } : {}),
            ...(selection?.agent ? { agent: selection.agent } : {}),
            ...(selection?.seed ? { seedOptions: selection.seed } : {}),
            ...(seedPending ? { seedPending: true as const } : {}),
            ...(selection?.explicit ? { explicitOptions: selection.explicit } : {}),
            ...(selection?.publishedPick ? { publishedPick: selection.publishedPick } : {}),
            ...(worktreeId ? { worktree: toRuntimeWorktreeSelector(worktreeId) } : {})
          }
        : undefined,
    [intent.kind, intent.restored, selection, seedPending, worktreeId]
  )
}

export function useNativeChatProvisionalLaunch(
  worktreeId: string | null | undefined,
  sessionId: string
) {
  const lifecycle = useStructuredAgentSessionLaunchLifecycle(worktreeId ?? '', sessionId)
  const retainedInput = structuredAgentSessionLaunchHasRetainedInput(worktreeId ?? '', sessionId)
  useEffect(() => {
    if (worktreeId && retainedInput && !getStructuredLaunchStateBySessionId(sessionId)) {
      restorePersistedStructuredLaunchState(worktreeId, sessionId)
    }
  }, [worktreeId, sessionId, retainedInput])
  const failure = useStructuredAgentSessionLaunchFailure(worktreeId ?? '', sessionId)
  const launch = useLaunchView(sessionId, worktreeId, lifecycle !== null && !retainedInput)
  const retry = useCallback(() => {
    if (worktreeId) {
      retryStructuredAgentSessionLaunch(worktreeId, sessionId)
    }
  }, [sessionId, worktreeId])
  const starting = lifecycle === 'pending' || (lifecycle === 'visibility-unknown' && !retainedInput)
  const sendThroughLaunch = useCallback(
    (
      text: string,
      requiresSession: boolean,
      send: () => boolean | 'queued'
    ): boolean | 'queued' | Promise<boolean> => {
      if (starting) {
        if (!worktreeId) {
          return false
        }
        if (
          !requiresSession &&
          sendMessageToStartingStructuredAgentSession(worktreeId, sessionId, text)
        ) {
          return true
        }
        const state = getStructuredLaunchStateBySessionId(sessionId)
        if (!state || state.intent.worktreeId !== worktreeId) {
          return false
        }
        // Upload only after publication and after the opening prompt releases its send slot.
        const { callers, promise } = state
        return Promise.all([promise, Promise.all(callers.promptDeliveryResults)]).then(
          ([receipt, results]) =>
            receipt.sessionId === sessionId &&
            !state.cancelled &&
            state.callers === callers &&
            callers.outcome === 'published' &&
            results.every((result) => result.delivered) &&
            send() !== false,
          () => false
        )
      }
      if (lifecycle !== 'failed' || !worktreeId) {
        return send()
      }
      if (!requiresSession && text.trim()) {
        return relaunchFailedStructuredAgentSessionWithMessage(worktreeId, sessionId, text) !== null
      }
      relaunchFailedStructuredAgentSessionForMessage(worktreeId, sessionId)
      return false
    },
    [lifecycle, sessionId, starting, worktreeId]
  )
  return {
    lifecycle,
    launch,
    failure,
    retry,
    starting,
    sendThroughLaunch,
    transportEnabled: retainedInput || lifecycle === null || lifecycle === 'published'
  }
}
