import { structuredAgentSessionSettledSends } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-settlement'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'

import { createSendCatchUp } from './structured-agent-session-send-catch-up'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'

/** Transient work and consent holders belong to the existing read owner, independently of its view transport. */
export function createStructuredAgentSessionReadActivity(
  alive: () => boolean,
  readState: () => StructuredAgentSessionState,
  /** The last send or admission settled: an owner no view holds can now be forgotten. */
  onIdle: () => void = () => {},
  resync?: () => void
) {
  const catchUp = resync ? createSendCatchUp(readState, resync) : null
  const operations = new Map<string, boolean>()
  let revision = 0
  let admission: {
    intent: string
    promise: Promise<void>
    current: () => boolean
    cancel: () => void
  } | null = null
  const isRetained = (): boolean => operations.size > 0 || admission !== null
  const settle = (id: string): void => {
    if (operations.delete(id)) {
      revision += 1
      if (alive() && !isRetained()) {
        onIdle()
      }
    }
  }
  const observe = (state: StructuredAgentSessionState): void => {
    if (operations.size) {
      const { cards, recorded } = structuredAgentSessionSettledSends(
        state.submissions,
        state.queuedMessages?.map((card) => card.messageId) ?? []
      )
      for (const id of operations.keys()) {
        if (cards.has(id) || recorded.has(id)) {
          settle(id)
        }
      }
    }
  }
  const trackSend: StructuredAgentSessionReadOwner['trackSend'] = (id) => {
    if (alive()) {
      operations.set(id, false)
      observe(readState())
    }
    return {
      issue: () => {
        if (alive() && operations.has(id)) {
          operations.set(id, true)
          revision += 1
        }
      },
      acknowledge: (cursor, accepted) => {
        if (alive()) {
          catchUp?.acknowledge(id, cursor, accepted)
        }
      },
      settle: (uncertain) => {
        if (!uncertain || operations.get(id) === false) {
          settle(id)
        }
      }
    }
  }
  const admit: StructuredAgentSessionReadOwner['admit'] = (intent, valid, effect) => {
    if (!alive()) {
      return Promise.resolve()
    }
    if (admission?.intent === intent && admission.current()) {
      return admission.promise
    }
    const previous = admission
    const { promise, resolve } = Promise.withResolvers<void>()
    const abort = new AbortController()
    const capturedRevision = revision
    const active = {
      intent,
      promise,
      current: (): boolean => alive() && admission === active && valid(),
      busy: (): boolean => revision !== capturedRevision || [...operations.values()].some(Boolean),
      signal: abort.signal,
      cancel: () => {
        abort.abort()
        resolve()
        if (admission === active) {
          admission = null
          if (alive() && !isRetained()) {
            onIdle()
          }
        }
      }
    }
    admission = active
    previous?.cancel()
    try {
      void Promise.resolve(effect(active)).then(active.cancel, active.cancel)
    } catch {
      active.cancel()
    }
    return promise
  }
  return {
    observe,
    trackSend,
    admit,
    settle,
    clearCatchUp: () => catchUp?.clear(),
    retained: isRetained,
    dispose: () => {
      operations.clear()
      admission?.cancel()
    }
  }
}
