import { useEffect, useRef } from 'react'
import type { AgentStatusChange } from '@/store/slices/agent-status/contracts/agent-status-contract'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { agentTurnEndedUncleanly } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS } from '#shared/feature-education/star-nag/star-nag-threshold'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { selectProactiveSurfaceBusy } from '@/store/onboarding/onboarding-settled-gate'
import { cornerCardTurnFree } from '@/lib/notifications/corner-card-turns'

// Leave a quiet window after completion so prompts cannot interrupt follow-up typing or status churn.
const QUIET_WINDOW_MS = 1200
const CHECK_DELAY_MS = 1200
/** How often an earned ask looks for a free corner; sending it sooner would spend it in line. */
const TURN_RECHECK_MS = 60_000
const NON_TYPING_MODIFIER_KEYS = new Set(['Alt', 'Control', 'Meta', 'Shift'])

type AgentValueMomentPreparation = Awaited<ReturnType<typeof window.api.starNag.agentValueMoment>>

function hasMeaningfulPrompt(entry: AgentStatusEntry): boolean {
  if (entry.prompt.trim()) {
    return true
  }
  return entry.stateHistory.some((history) => history.prompt.trim())
}

function countSuccessfulDoneTransitions(changes: readonly AgentStatusChange[]): number {
  let count = 0
  for (const { previous: previousEntry, current: entry } of changes) {
    if (
      previousEntry &&
      entry &&
      previousEntry.state !== 'done' &&
      entry.state === 'done' &&
      // Session-boundary done is idle connection, not completed work; resume must not trigger a launch-time nag.
      entry.sessionBoundary !== true &&
      !agentTurnEndedUncleanly(entry) &&
      // A new done, not a return to one dated before the work it ended (a command at rest).
      entry.stateStartedAt >= previousEntry.stateStartedAt &&
      hasMeaningfulPrompt(entry)
    ) {
      count += 1
      if (count >= STAR_NAG_VALUE_MOMENT_MIN_CLEAN_RUNS) {
        break
      }
    }
  }
  return count
}

function isSurfaceOrAgentBusy(): boolean {
  const state = useAppStore.getState()
  return (
    state.agentStatusByPaneKey.projection.hasActiveAgents() || selectProactiveSurfaceBusy(state)
  )
}

// Busy agents, typing, or a tour/modal on screen mean retry later rather than spend the one-time ask.
function isQuietMoment(lastActivityAt: number): boolean {
  return (
    !isSurfaceOrAgentBusy() &&
    cornerCardTurnFree('star-nag') &&
    Date.now() - lastActivityAt >= QUIET_WINDOW_MS
  )
}

function isTypingKeyEvent(event: KeyboardEvent): boolean {
  return !NON_TYPING_MODIFIER_KEYS.has(event.key)
}

type ValueMomentObserverState = {
  pending: boolean
  requested: boolean
  inFlight: boolean
  unrecordedRuns: number
  mounted: boolean
  preparation: AgentValueMomentPreparation | null
  lastActivityAt: number
  timer: ReturnType<typeof setTimeout> | null
}

async function runValueMomentCheck(
  state: ValueMomentObserverState,
  reschedule: () => void
): Promise<void> {
  state.inFlight = true
  let shouldReschedule = false
  try {
    if (!state.preparation) {
      const batchSize = state.unrecordedRuns
      const preparation = await window.api.starNag.agentValueMoment(batchSize)
      if (!state.mounted) {
        return
      }
      if (preparation.status === 'busy') {
        shouldReschedule = true
        return
      }
      if (preparation.status === 'waiting') {
        state.unrecordedRuns -= batchSize
        state.pending = state.unrecordedRuns > 0
        shouldReschedule = state.pending
        return
      }
      state.preparation = preparation
      if (preparation.status !== 'ready') {
        state.unrecordedRuns = 0
        state.pending = false
        state.requested = true
        return
      }
    }
    if (!state.mounted) {
      return
    }
    if (!isQuietMoment(state.lastActivityAt)) {
      shouldReschedule = true
      return
    }
    state.preparation = null
    if ((await window.api.starNag.showAgentValueMoment()) === 'prepare-again') {
      shouldReschedule = true
      return
    }
    state.unrecordedRuns = 0
    state.pending = false
    state.requested = true
  } catch {
    state.pending = false
    state.unrecordedRuns = 0
  } finally {
    state.inFlight = false
    if (shouldReschedule) {
      reschedule()
    }
  }
}

function scheduleValueMomentCheck(state: ValueMomentObserverState): void {
  if (!state.mounted || !state.pending || state.requested || state.inFlight) {
    return
  }
  if (isSurfaceOrAgentBusy()) {
    return
  }
  if (state.timer) {
    clearTimeout(state.timer)
  }
  // Runs are still recorded meanwhile; only the prepared ask waits.
  if (state.preparation && !cornerCardTurnFree('star-nag')) {
    state.timer = setTimeout(() => {
      state.timer = null
      scheduleValueMomentCheck(state)
    }, TURN_RECHECK_MS)
    return
  }
  const quietRemaining = Math.max(0, QUIET_WINDOW_MS - (Date.now() - state.lastActivityAt))
  state.timer = setTimeout(
    () => {
      state.timer = null
      if (!state.mounted || !state.pending || state.requested || state.inFlight) {
        return
      }
      if (isSurfaceOrAgentBusy()) {
        return
      }
      if (Date.now() - state.lastActivityAt < QUIET_WINDOW_MS) {
        scheduleValueMomentCheck(state)
        return
      }
      void runValueMomentCheck(state, () => scheduleValueMomentCheck(state))
    },
    Math.max(CHECK_DELAY_MS, quietRemaining)
  )
}

export function SecondaryStarNagRunObserver(): null {
  const projection = useAppStoreKey('agentStatusByPaneKey', (status) => status.projection)
  useEffect(() => {
    let unsubscribe: (() => void) | undefined
    const stopWatching = window.api.starNag.onRecorderChanged((enabled) => {
      unsubscribe?.()
      unsubscribe = undefined
      if (enabled) {
        unsubscribe = projection.subscribeTransitions((changes) => {
          const count = countSuccessfulDoneTransitions(changes)
          if (count > 0) {
            void window.api.starNag.agentValueMoment(count).catch(console.error)
          }
        })
      }
    })
    return () => {
      stopWatching()
      unsubscribe?.()
    }
  }, [projection])
  return null
}

export function StarNagAgentValueMomentObserver(): null {
  const projection = useAppStoreKey(
    'agentStatusByPaneKey',
    (agentStatusByPaneKey) => agentStatusByPaneKey.projection
  )
  const stateRef = useRef<ValueMomentObserverState>({
    pending: false,
    requested: false,
    inFlight: false,
    unrecordedRuns: 0,
    mounted: true,
    preparation: null,
    lastActivityAt: 0,
    timer: null
  })

  useEffect(() => {
    const markTyping = (event: Event): void => {
      if (event instanceof KeyboardEvent && !isTypingKeyEvent(event)) {
        return
      }
      stateRef.current.lastActivityAt = Date.now()
    }
    addAppKeyListener('keydown', markTyping)
    window.addEventListener('input', markTyping, true)
    return () => {
      removeAppKeyListener('keydown', markTyping)
      window.removeEventListener('input', markTyping, true)
    }
  }, [])

  useEffect(
    () =>
      projection.subscribeTransitions((changes) => {
        const state = stateRef.current
        if (state.requested) {
          return
        }
        const doneCount = countSuccessfulDoneTransitions(changes)
        if (doneCount > 0) {
          state.lastActivityAt = Date.now()
          state.unrecordedRuns += doneCount
          state.pending = true
        }
        if (state.pending && !state.inFlight && (doneCount > 0 || !state.timer)) {
          scheduleValueMomentCheck(state)
        }
      }),
    [projection]
  )

  useEffect(() => {
    let wasBusy = selectProactiveSurfaceBusy(useAppStore.getState())
    return useAppStore.subscribeKeys(
      ['activeContextualTourId', 'activeModal', 'contextualToursOnboardingVisible'],
      (appState) => {
        const busy = selectProactiveSurfaceBusy(appState)
        if (busy === wasBusy) {
          return
        }
        wasBusy = busy
        const state = stateRef.current
        if (!busy && state.pending && !state.requested && !state.inFlight && !state.timer) {
          scheduleValueMomentCheck(state)
        }
      }
    )
  }, [])

  useEffect(() => {
    const state = stateRef.current
    state.mounted = true
    return () => {
      state.mounted = false
      if (state.timer) {
        clearTimeout(state.timer)
        state.timer = null
      }
    }
  }, [])

  return null
}
