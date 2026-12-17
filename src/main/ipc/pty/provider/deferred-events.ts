import { PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS } from '../delivery/constants'
import { capturePtyTarget } from '../input-queue'
import { isCurrentPtyExit } from './ownership-state'
import type { PtyProviderListeners } from './subscribe'

type Exit = Parameters<PtyProviderListeners['exit']>[0]
type Gap = Extract<Parameters<PtyProviderListeners['background']>[0], { kind: 'dataGap' }>
type Recovery = {
  current: () => boolean
  gap?: Gap
  exit?: Exit
}

export function deferProviderEvents(
  load: () => Promise<{ listeners: PtyProviderListeners }>,
  reportError: (error: unknown) => void
) {
  // Failed imports retain a single gap and exit per PTY, never the raw stream.
  const pending = new Map<string, Recovery>()
  let buffered = 0

  function defer(
    id: string,
    deliver: (listeners: PtyProviderListeners) => void,
    recover?: (record: Recovery) => void
  ): void {
    const current = capturePtyTarget(id)
    void load()
      .then(
        ({ listeners }) => {
          if (current()) {
            deliver(listeners)
          }
        },
        () => {
          if (recover && current()) {
            const prior = pending.get(id)
            const record = prior?.current() ? prior : { current }
            recover(record)
            pending.set(id, record)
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
      defer(event.id, (live) => live.data(event), rememberGap(gap))
    },
    exit(event) {
      if (!isCurrentPtyExit(event)) {
        return
      }
      defer(
        event.id,
        (live) => live.exit(event),
        (record) => {
          record.exit = event
        }
      )
    },
    background(event) {
      defer(
        event.id,
        (live) => live.background(event),
        event.kind === 'dataGap' ? rememberGap(event) : undefined
      )
    },
    unavailable(event) {
      defer(event.id, (live) => live.unavailable(event))
    }
  }

  return {
    listeners,
    resetBudget() {
      buffered = 0
    },
    replay(live: PtyProviderListeners) {
      for (const record of pending.values()) {
        if (!record.current()) {
          continue
        }
        try {
          if (record.gap) {
            live.background(record.gap)
          }
        } catch (error) {
          reportError(error)
        }
        try {
          if (record.exit && record.current()) {
            live.exit(record.exit)
          }
        } catch (error) {
          reportError(error)
        }
      }
      pending.clear()
    }
  }
}
