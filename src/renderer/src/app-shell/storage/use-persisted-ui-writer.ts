import { useEffect, useMemo } from 'react'
import { selectPersistedActiveView } from '../startup/active-view-persist'
import { useAppStore } from '../../store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '../platform/web-client-location'
import {
  writeWebChatReadMarkEdits,
  type WebChatReadMarks
} from '@/web/preload-api/preferences/web-chat-read-mark-storage'
import { adoptChatReadMarkAliases } from '@/store/slices/agent-status/structured-sessions/chat-read-mark-aliases'
import { panelWidthsForWrite } from '@/web/preload-api/preferences/web-new-host-ui-keys'
import type { WebUiApi } from '@/web/preload-api/preferences/web-ui-api'
import {
  sendDesktopPersistedUIUpdates,
  webHostOwnsActivityMarks
} from './persisted-ui-activity-mark-writes'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  capturePersistedUIWriteBaseline,
  changedPanelWidthKeys,
  diffPersistedUIWriteFields,
  PERSISTED_UI_WRITE_BASELINE_FIELDS,
  createPersistedUIWriteSelector,
  deferPanelWidthsWhileInFlight,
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
    const deferredWidths = deferPanelWidthsWhileInFlight(
      changed,
      state.persistedUIWriteInFlightCounts,
      isWebClientLocation()
    )
    if (deferredWidths.deferred) {
      // A paired web width write sends a delta against the baseline, which only moves when the
      // in-flight write settles. Sending the widths now could omit a panel restored to its old
      // width, so hold back only the widths and let the trailing diff compute their next delta
      // against the folded baseline. Unrelated fields in this batch still persist.
      changed = deferredWidths.changed
      scheduleTrailing()
    }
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
    // Widths this write carries that differ from the baseline: hydration keeps these panels local
    // even if the user flips one back to its old width while the write is in flight.
    const sentPanelWidths =
      changed.rightSidebarWidthByPanel === undefined
        ? []
        : changedPanelWidthKeys(
            changed.rightSidebarWidthByPanel,
            baseline?.rightSidebarWidthByPanel
          )
    state.notePersistedUIWriteStarted(fields, sentPanelWidths)
    let request: Promise<void>
    try {
      // A paired web client has no live UI updates; send only panel widths this write changed
      // against the baseline so another client's newer widths for other panels survive. This runs
      // before both the mark-carrying and the resize-only send paths. Desktop windows keep the
      // complete map because their secondary-window chrome storage replaces the map instead of merging.
      const updates = panelWidthsForWrite(
        persistedUIWriteFieldsToWireUpdate(changed),
        baseline?.rightSidebarWidthByPanel,
        isWebClientLocation()
      )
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
      useAppStore.getState().notePersistedUIWriteSettled(fields, null, {
        panelWidths: sentPanelWidths
      })
      return
    }
    // Use two-argument then so an ack-handler throw cannot trigger double settlement in the rejection branch.
    request.then(
      () => {
        const latest = useAppStore.getState()
        if (latest.persistedUIWriteBaselineGeneration === sentAtGeneration) {
          adoptChatReadMarkAliases(changed)
        }
        latest.notePersistedUIWriteSettled(fields, changed, {
          sentAtGeneration,
          panelWidths: sentPanelWidths
        })
        scheduleTrailing()
      },
      () => {
        useAppStore.getState().notePersistedUIWriteSettled(fields, null, {
          panelWidths: sentPanelWidths
        })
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

/** Diff against hydrated/acknowledged state so concurrent mobile/web writes cannot be overwritten by stale sibling fields (STA-5781). Main merges partial updates.
 * Keep activeView off this debounce; its tiny separate preference avoids full durable writes per navigation (#9002). */
export function usePersistedUIWriter(): void {
  const controller = useMemo(() => createPersistedUIWriteController(), [])
  const persistedUIReady = useAppStoreKey('persistedUIReady')
  const activeView = useAppStoreFields(
    [
      'activeView',
      'appRailPreview',
      'previousViewBeforePlugins',
      'worktreeNavHistory',
      'worktreeNavHistoryIndex'
    ],
    selectPersistedActiveView
  )
  const selectUi = useMemo(() => createPersistedUIWriteSelector(), [])
  const ui = useAppStore(selectUi)
  useEffect(() => {
    controller.activate()
    return () => controller.dispose()
  }, [controller])
  useEffect(() => {
    // Diff against last hydration plus flushed writes; never echo unchanged remote fields. Read baseline via getState so broadcasts cannot rerender/rearm this debounce.
    const armBaseline = useAppStore.getState().persistedUIWriteBaseline
    if (!persistedUIReady || !armBaseline) {
      return
    }
    if (Object.keys(diffPersistedUIWriteFields(ui, armBaseline)).length === 0) {
      return
    }
    const timer = window.setTimeout(() => {
      // Rediff at fire time for intervening broadcasts; baseline is not an effect dependency so remote traffic cannot starve the timer.
      const state = useAppStore.getState()
      const baseline = state.persistedUIWriteBaseline
      if (!baseline) {
        return
      }
      const changed = diffPersistedUIWriteFields(capturePersistedUIWriteBaseline(state), baseline)
      if (Object.keys(changed).length === 0) {
        return
      }
      controller.send(changed)
    }, 150)

    return () => window.clearTimeout(timer)
  }, [controller, persistedUIReady, ui])

  // activeView uses a tiny profile preference rather than the multi-MB durable writer (#9002).
  // Secondary windows never overwrite main's saved top-level view.
  useEffect(() => {
    if (!persistedUIReady || !isMainWindow()) {
      return
    }
    void window.api.ui.set({ activeView })
  }, [activeView, persistedUIReady])
}
