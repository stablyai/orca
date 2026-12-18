import { PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS } from '../delivery/constants'
import { isCurrentPtyExit, ptyIncarnationById, ptyOwnership } from './ownership-state'
import { localProvider, localProviderGeneration, resolvePtyExecutionHost } from './registry'
import type { PtyProviderListeners } from './subscribe'

type Exit = Parameters<PtyProviderListeners['exit']>[0]
type Gap = Extract<Parameters<PtyProviderListeners['background']>[0], { kind: 'dataGap' }>
type Recovery = {
  incarnationId?: string
  exitQueued?: boolean
  synthetic?: () => void
  replaySynthetic?: boolean
  current: (restartExit?: boolean) => boolean
  gap?: Gap
  exit?: Exit
}

export function deferProviderEvents(
  load: () => Promise<{ listeners: PtyProviderListeners }>,
  reportError: (error: unknown) => void,
  retireInput?: (id: string) => void
) {
  // Failed imports retain a single gap and exit per PTY, never the raw stream.
  const pending = new Map<string, Recovery>()
  let buffered = 0

  function recordFor(id: string, incarnationId = ptyIncarnationById.get(id)): Recovery {
    const generation = localProviderGeneration
    const prior = pending.get(id)
    if (
      prior?.current() &&
      (!incarnationId || !prior.incarnationId || prior.incarnationId === incarnationId)
    ) {
      prior.incarnationId ??= incarnationId
      return prior
    }
    if (prior) {
      prior.current = () => false
    }
    const host = resolvePtyExecutionHost(id)
    const tracked = ptyIncarnationById.has(id)
    const record: Recovery = {
      incarnationId,
      current: (restartExit = false) => {
        if (host !== resolvePtyExecutionHost(id)) {
          return false
        }
        // Only owner-checked restart exits may outlive a provider swap. A new route owns its own teardown.
        if (generation !== localProviderGeneration && !restartExit) {
          return false
        }
        if (restartExit && (localProvider.hasPty?.(id) || localProvider.getPtyRoute?.(id))) {
          return false
        }
        const live = ptyIncarnationById.get(id)
        // An observed exit can outlive shutdown's removal of both ownership entries.
        return (
          live === record.incarnationId ||
          (live === undefined && (!tracked || !ptyOwnership.has(id)))
        )
      }
    }
    pending.set(id, record)
    return record
  }

  function defer(
    record: Recovery,
    deliver: (listeners: PtyProviderListeners) => void,
    recover?: (record: Recovery) => void,
    restartExit?: true
  ): void {
    void load()
      .then(
        ({ listeners }) => {
          if (record.current(restartExit)) {
            deliver(listeners)
          }
        },
        () => {
          if (recover && record.current(restartExit)) {
            recover(record)
          }
        }
      )
      .catch(reportError)
  }

  function rememberGap(gap: Gap): (record: Recovery) => void {
    return (record) => {
      const prior = record.gap
      record.gap = {
        id: gap.id,
        kind: 'dataGap',
        droppedChars: (prior?.droppedChars ?? 0) + gap.droppedChars,
        sequenceChars: (prior?.sequenceChars ?? 0) + (gap.sequenceChars ?? gap.droppedChars)
      }
    }
  }

  const listeners: PtyProviderListeners = {
    data(event) {
      const gap: Gap = {
        id: event.id,
        kind: 'dataGap',
        droppedChars: event.data.length,
        sequenceChars: event.runtimeFed ? 0 : (event.sequenceChars ?? event.data.length)
      }
      if (buffered + event.data.length > PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS) {
        listeners.background(gap)
        return
      }
      buffered += event.data.length
      defer(recordFor(event.id), (live) => live.data(event), rememberGap(gap))
    },
    exit(event) {
      if (!isCurrentPtyExit(event)) {
        return
      }
      const record = recordFor(event.id, event.incarnationId)
      if (record.exitQueued) {
        return
      }
      record.exitQueued = true
      retireInput?.(event.id)
      // A cold synthetic exit may have already reached the runtime while import was failing.
      const payload = record.synthetic ? { ...event, runtimeFed: true as const } : event
      defer(
        record,
        (live) => live.exit(payload),
        (missed) => {
          missed.exit = payload
        },
        event.replacedByRestart
      )
    },
    background(event) {
      defer(
        recordFor(event.id),
        (live) => live.background(event),
        event.kind === 'dataGap' ? rememberGap(event) : undefined
      )
    },
    unavailable(event) {
      defer(recordFor(event.id), (live) => live.unavailable(event))
    }
  }

  return {
    listeners,
    hasPendingExit(id: string, incarnationId?: string): boolean {
      const record = pending.get(id)
      return Boolean(
        record?.exitQueued && record.current() && record.incarnationId === incarnationId
      )
    },
    deferSyntheticExit(event: Exit, dispatch: () => void) {
      const record = recordFor(event.id, event.incarnationId)
      if (record.exitQueued || record.synthetic) {
        return
      }
      retireInput?.(event.id)
      const deliver = () => {
        if (
          !record.exitQueued &&
          record.current() &&
          !ptyOwnership.has(event.id) &&
          !ptyIncarnationById.has(event.id)
        ) {
          dispatch()
        }
      }
      record.synthetic = deliver
      defer(
        record,
        () => deliver(),
        (missed) => {
          missed.replaySynthetic = true
        }
      )
    },
    resetBudget() {
      buffered = 0
    },
    replay(live: PtyProviderListeners) {
      for (const record of pending.values()) {
        try {
          if (record.gap && record.current()) {
            live.background(record.gap)
          }
        } catch (error) {
          reportError(error)
        }
        try {
          if (record.exit && record.current(record.exit.replacedByRestart)) {
            live.exit(record.exit)
          } else if (record.replaySynthetic) {
            record.synthetic?.()
          }
        } catch (error) {
          reportError(error)
        }
      }
      pending.clear()
    }
  }
}
