import { useEffect } from 'react'
import { useAppStore } from '../../store/index'
import { isWebClientLocation } from '../platform/web-client-location'
import {
  writeWebChatReadMarkEdits,
  type WebChatReadMarks
} from '@/web/preload-api/preferences/web-chat-read-mark-storage'
import { adoptChatReadMarkAliases } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import type { WebUiApi } from '@/web/preload-api/preferences/web-ui-api'
import {
  sendDesktopPersistedUIUpdates,
  webHostOwnsActivityMarks
} from './persisted-ui-activity-mark-writes'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields,
  PERSISTED_UI_WRITE_BASELINE_FIELDS,
  persistedUIWriteFieldsToWireUpdate,
  type PersistedUIWriteBaseline
} from '../../store/slices/ui/persisted-ui-write-baseline'

/** Protect in-flight fields from hydration reverting local flip-backs. Fold acknowledged patches only into the same baseline generation, then debounce a fresh diff for edits made during flight.
 * Rejected writes remain dirty until a new edit; never auto-retry a terminal failure. setWithAck exposes failures swallowed by web’s plain set. */
type PersistedUIWriteController = {
  activate: () => void
  send: (changed: Partial<PersistedUIWriteBaseline>) => void
  scheduleTrailing: () => void
  dispose: () => void
}

function createPersistedUIWriteController(): PersistedUIWriteController {
  let disposed = false
  let trailingTimer: number | null = null

  const scheduleTrailing = (): void => {
    if (disposed) {
      return
    }
    if (trailingTimer !== null) {
      window.clearTimeout(trailingTimer)
    }
    trailingTimer = window.setTimeout(() => {
      trailingTimer = null
      if (disposed) {
        return
      }
      const state = useAppStore.getState()
      if (Object.keys(state.persistedUIWriteInFlightCounts).length > 0) {
        return
      }
      const baseline = state.persistedUIWriteBaseline
      if (!baseline) {
        return
      }
      const trailing = diffPersistedUIWriteFields(capturePersistedUIWriteBaseline(state), baseline)
      if (Object.keys(trailing).length > 0) {
        controller.send(trailing)
      }
    }, 150)
  }

  const send = (changed: Partial<PersistedUIWriteBaseline>): void => {
    if (disposed) {
      return
    }
    const state = useAppStore.getState()
    const baseline = state.persistedUIWriteBaseline
    let marks: Partial<WebChatReadMarks> | undefined
    if (isWebClientLocation()) {
      const {
        activityClearedAtByPaneKey,
        manuallyUnreadTurnsByPaneKey,
        ...hostAndOtherLocalChanges
      } = changed
      // A host with its own mark store hears read marks from activity-mark-host-sync, per key and in its keys;
      // until its capabilities are known they wait here, so an older host's own reads are never overwritten whole.
      const hostOwnsMarks = webHostOwnsActivityMarks()
      if (
        hostAndOtherLocalChanges.acknowledgedAgentsByPaneKey &&
        baseline &&
        hostOwnsMarks !== false
      ) {
        const { acknowledgedAgentsByPaneKey } = hostAndOtherLocalChanges
        delete hostAndOtherLocalChanges.acknowledgedAgentsByPaneKey
        if (hostOwnsMarks) {
          useAppStore.setState({
            persistedUIWriteBaseline: { ...baseline, acknowledgedAgentsByPaneKey }
          })
        }
      }
      if (activityClearedAtByPaneKey || manuallyUnreadTurnsByPaneKey) {
        marks = {
          ...(activityClearedAtByPaneKey && { activityClearedAtByPaneKey }),
          ...(manuallyUnreadTurnsByPaneKey && { manuallyUnreadTurnsByPaneKey })
        }
      }
      changed = hostAndOtherLocalChanges
    }
    const fields = PERSISTED_UI_WRITE_BASELINE_FIELDS.filter((field) =>
      Object.hasOwn(changed, field)
    )
    if (fields.length === 0) {
      if (baseline && marks) {
        try {
          const persisted = writeWebChatReadMarkEdits(marks, baseline)
          useAppStore.setState({
            ...persisted,
            persistedUIWriteBaseline: { ...baseline, ...persisted }
          })
        } catch {
          // Leave local marks dirty when storage rejects the write.
        }
      }
      return
    }
    const sentAtGeneration = state.persistedUIWriteBaselineGeneration
    state.notePersistedUIWriteStarted(fields)
    let request: Promise<void>
    try {
      const updates = persistedUIWriteFieldsToWireUpdate(changed)
      if (baseline && marks) {
        const ui: Window['api']['ui'] & {
          setPersistedUIWithAck?: WebUiApi['setPersistedUIWithAck']
        } = window.api.ui
        const setPersistedUIWithAck = ui.setPersistedUIWithAck
        if (typeof setPersistedUIWithAck !== 'function') {
          throw new TypeError('Web UI persistence is unavailable')
        }
        const persisted = setPersistedUIWithAck.call(ui, updates, marks, baseline)
        request = persisted.request
        useAppStore.setState({
          ...persisted.marks,
          persistedUIWriteBaseline: { ...baseline, ...persisted.marks }
        })
      } else {
        request = sendDesktopPersistedUIUpdates(updates, baseline)
      }
    } catch {
      // Settle even synchronous failure so fields cannot stay pinned against hydration forever.
      useAppStore.getState().notePersistedUIWriteSettled(fields, null)
      return
    }
    // Use two-argument then so an ack-handler throw cannot trigger double settlement in the rejection branch.
    request.then(
      () => {
        const latest = useAppStore.getState()
        if (latest.persistedUIWriteBaselineGeneration === sentAtGeneration) {
          adoptChatReadMarkAliases(changed)
        }
        latest.notePersistedUIWriteSettled(fields, changed, { sentAtGeneration })
        scheduleTrailing()
      },
      () => {
        useAppStore.getState().notePersistedUIWriteSettled(fields, null)
        // Flush newer pending edits, not the rejected patch itself; terminal failures must not loop.
        const state = useAppStore.getState()
        const baseline = state.persistedUIWriteBaseline
        const dirty = baseline
          ? diffPersistedUIWriteFields(capturePersistedUIWriteBaseline(state), baseline)
          : {}
        const current = capturePersistedUIWriteBaseline(state)
        const changedDuringFlight = fields.some(
          (field) => !Object.is(current[field], changed[field])
        )
        const shouldRetry =
          changedDuringFlight ||
          PERSISTED_UI_WRITE_BASELINE_FIELDS.some(
            (field) => Object.hasOwn(dirty, field) && !fields.includes(field)
          )
        if (shouldRetry) {
          scheduleTrailing()
        }
      }
    )
  }

  const controller: PersistedUIWriteController = {
    activate: () => {
      disposed = false
    },
    send,
    scheduleTrailing,
    dispose: () => {
      disposed = true
      if (trailingTimer !== null) {
        window.clearTimeout(trailingTimer)
        trailingTimer = null
      }
    }
  }
  return controller
}

function persistedUIWriteBaselineEqual(
  a: PersistedUIWriteBaseline,
  b: PersistedUIWriteBaseline
): boolean {
  for (const field of PERSISTED_UI_WRITE_BASELINE_FIELDS) {
    if (!Object.is(a[field], b[field])) {
      return false
    }
  }
  return true
}

/** Diff against hydrated/acknowledged state so concurrent mobile/web writes cannot be overwritten by stale sibling fields (STA-5781). Main merges partial updates.
 * Keep activeView off this debounce; its tiny separate preference avoids full durable writes per navigation (#9002). */
export function usePersistedUIWriter(): void {
  // Subscribe imperatively outside React so persisted UI edits never re-render the root App tree.
  useEffect(() => {
    const controller = createPersistedUIWriteController()
    controller.activate()

    let debounceTimer: number | null = null
    let lastReady = false
    let lastObservedUI: PersistedUIWriteBaseline | null = null
    let lastSentActiveView: ReturnType<typeof useAppStore.getState>['activeView'] | null = null

    const clearDebounce = (): void => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer)
        debounceTimer = null
      }
    }

    const sync = (state: ReturnType<typeof useAppStore.getState>): void => {
      if (!state.persistedUIReady) {
        if (lastReady) {
          lastReady = false
          lastObservedUI = null
          lastSentActiveView = null
          clearDebounce()
        }
        return
      }

      // activeView uses a tiny profile preference rather than the multi-MB durable writer (#9002).
      if (!lastReady || state.activeView !== lastSentActiveView) {
        lastSentActiveView = state.activeView
        void window.api.ui.set({ activeView: state.activeView })
      }

      const currentUI = capturePersistedUIWriteBaseline(state)
      const uiChanged =
        !lastReady || !lastObservedUI || !persistedUIWriteBaselineEqual(currentUI, lastObservedUI)
      lastReady = true
      if (!uiChanged) {
        return
      }
      lastObservedUI = currentUI

      // Diff against last hydration plus flushed writes; never echo unchanged remote fields. Baseline updates alone do not rearm this debounce.
      clearDebounce()
      const armBaseline = state.persistedUIWriteBaseline
      if (
        !armBaseline ||
        Object.keys(diffPersistedUIWriteFields(currentUI, armBaseline)).length === 0
      ) {
        return
      }
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        // Rediff at fire time for intervening broadcasts; baseline changes do not starve the timer.
        const latest = useAppStore.getState()
        const baseline = latest.persistedUIWriteBaseline
        if (!baseline) {
          return
        }
        const changed = diffPersistedUIWriteFields(
          capturePersistedUIWriteBaseline(latest),
          baseline
        )
        if (Object.keys(changed).length === 0) {
          return
        }
        controller.send(changed)
      }, 150)
    }

    sync(useAppStore.getState())
    const unsubscribe = useAppStore.subscribe(sync)

    return () => {
      unsubscribe()
      clearDebounce()
      controller.dispose()
    }
  }, [])
}
