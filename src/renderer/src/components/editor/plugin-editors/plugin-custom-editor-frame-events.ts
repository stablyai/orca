import {
  CUSTOM_EDITOR_SELECTION_MAX_BYTES,
  CUSTOM_EDITOR_SELECTION_RATE_LIMIT,
  isCustomEditorSelectionEvent,
  readCustomEditorKeyChord,
  readCustomEditorSelection,
  sameCustomEditorSelection,
  type CustomEditorSelection
} from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import {
  createPanelMessageBudget,
  structuredCloneMessageBytes
} from '../../../../../shared/plugins/frames/plugin-panel-message-budget'
import {
  readPluginEnvelope,
  type PluginEvent
} from '../../../../../shared/plugins/frames/plugin-protocol'
import type { PluginFrameMessageContext } from '../../plugins/frames/plugin-frame-host-lanes'
import type { CustomEditorHostOptions } from './plugin-custom-editor-host-types'

/** A custom editor frame's own events. True when it announced that its session merges outside
 *  changes, which the host remembers for the frame's life. */
export function handleCustomEditorFrameEvent(
  event: PluginEvent,
  context: PluginFrameMessageContext,
  options: Pick<CustomEditorHostOptions, 'onFrameProgress' | 'onKeyChord' | 'onMergesOutside'>
): boolean {
  if (event.event === FRAME_EVENTS.editorMerges) {
    options.onMergesOutside?.()
    return true
  }
  if (event.event === FRAME_EVENTS.editorSubscribed) {
    options.onFrameProgress?.('subscribed')
    return false
  }
  const chord =
    event.event === FRAME_EVENTS.editorKeydown ? readCustomEditorKeyChord(event.payload) : null
  if (chord) {
    options.onKeyChord?.(chord, context)
  }
  return false
}

export type CustomEditorSelectionChannel = {
  claim: (data: unknown) => boolean
  clear: () => void
  reset: () => void
  getSnapshot: () => CustomEditorSelection | null
  subscribe: (listener: () => void) => () => void
}

/** Dedicated budgeted lane for `editor.selectionChanged`, isolated from edit and host budgets. */
export function createCustomEditorSelectionChannel(
  options: Pick<CustomEditorHostOptions, 'onSelectionChange' | 'selectionBudget'>,
  now: () => number,
  onClear?: () => void
): CustomEditorSelectionChannel {
  const budget =
    options.selectionBudget ??
    createPanelMessageBudget({
      maxBytes: CUSTOM_EDITOR_SELECTION_MAX_BYTES,
      ...CUSTOM_EDITOR_SELECTION_RATE_LIMIT
    })
  const maxBytes = budget.maxBytes ?? CUSTOM_EDITOR_SELECTION_MAX_BYTES
  const listeners = new Set<() => void>()
  let current: CustomEditorSelection | null = null
  let frameHasSelection = false
  let hasTrailing = false
  let trailing: CustomEditorSelection | null = null
  let trailingTimer: ReturnType<typeof setTimeout> | null = null

  const hasObserver = (): boolean => listeners.size > 0 || options.onSelectionChange !== undefined

  const notifyListeners = (): void => {
    for (const listener of listeners) {
      listener()
    }
  }

  const cancelTrailing = (): void => {
    hasTrailing = false
    trailing = null
    if (trailingTimer !== null) {
      clearTimeout(trailingTimer)
      trailingTimer = null
    }
  }

  const applySelection = (next: CustomEditorSelection | null): void => {
    if (!sameCustomEditorSelection(next, current)) {
      current = next
      options.onSelectionChange?.(next)
      notifyListeners()
    }
  }

  const scheduleTrailing = (timestamp: number): void => {
    if (trailingTimer !== null) {
      return
    }
    const delay = Math.max(
      1,
      budget.retryAfterMs?.(timestamp) ?? CUSTOM_EDITOR_SELECTION_RATE_LIMIT.perMs
    )
    trailingTimer = setTimeout(flushTrailing, delay)
  }

  const flushTrailing = (): void => {
    trailingTimer = null
    if (!hasTrailing || !hasObserver()) {
      hasTrailing = false
      trailing = null
      return
    }
    const next = trailing
    hasTrailing = false
    trailing = null
    if (sameCustomEditorSelection(next, current)) {
      return
    }
    const timestamp = now()
    if (budget.admit(timestamp, 1) === 'rate_limited') {
      hasTrailing = true
      trailing = next
      scheduleTrailing(timestamp)
      return
    }
    applySelection(next)
  }

  return {
    claim(data) {
      if (!isCustomEditorSelectionEvent(data)) {
        return false
      }
      if (!hasObserver()) {
        return true
      }
      const timestamp = now()
      const bytes = structuredCloneMessageBytes(data, maxBytes)
      if (bytes > maxBytes) {
        budget.admit(timestamp, bytes)
        return true
      }
      const message = readPluginEnvelope(data)
      if (message?.kind !== 'evt' || message.event !== FRAME_EVENTS.editorSelectionChanged) {
        budget.admit(timestamp, bytes)
        return true
      }
      const parsed = readCustomEditorSelection(message.payload)
      if (!parsed.valid) {
        budget.admit(timestamp, bytes)
        return true
      }
      frameHasSelection = true
      if (sameCustomEditorSelection(parsed.selection, current)) {
        if (hasTrailing) {
          cancelTrailing()
        }
        return true
      }
      const refusal = budget.admit(timestamp, bytes)
      if (refusal === 'oversized') {
        return true
      }
      if (refusal === 'rate_limited') {
        hasTrailing = true
        trailing = parsed.selection
        scheduleTrailing(timestamp)
        return true
      }
      cancelTrailing()
      applySelection(parsed.selection)
      return true
    },
    clear() {
      const shouldInvalidateFrame = hasObserver() || frameHasSelection
      cancelTrailing()
      frameHasSelection = false
      if (current !== null) {
        current = null
        notifyListeners()
      }
      if (shouldInvalidateFrame) {
        onClear?.()
      }
    },
    reset() {
      cancelTrailing()
      frameHasSelection = false
      if (current !== null) {
        current = null
        options.onSelectionChange?.(null)
        notifyListeners()
      }
    },
    getSnapshot: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (!hasObserver()) {
          cancelTrailing()
          current = null
        }
      }
    }
  }
}
