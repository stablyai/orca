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
}

/** Dedicated budgeted lane for `editor.selectionChanged`, isolated from edit and host budgets. */
export function createCustomEditorSelectionChannel(
  options: Pick<CustomEditorHostOptions, 'onSelectionChange' | 'selectionBudget'>,
  now: () => number
): CustomEditorSelectionChannel {
  const budget =
    options.selectionBudget ??
    createPanelMessageBudget({
      maxBytes: CUSTOM_EDITOR_SELECTION_MAX_BYTES,
      ...CUSTOM_EDITOR_SELECTION_RATE_LIMIT
    })
  let current: CustomEditorSelection | null = null
  let hasTrailing = false
  let trailing: CustomEditorSelection | null = null
  let trailingTimer: ReturnType<typeof setTimeout> | null = null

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
    if (!hasTrailing) {
      return
    }
    const next = trailing
    hasTrailing = false
    trailing = null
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
      const timestamp = now()
      const bytes = structuredCloneMessageBytes(data, CUSTOM_EDITOR_SELECTION_MAX_BYTES)
      const refusal = budget.admit(timestamp, bytes)
      if (refusal === 'oversized') {
        return true
      }
      if (refusal === 'rate_limited') {
        if (bytes > CUSTOM_EDITOR_SELECTION_MAX_BYTES) {
          return true
        }
        const message = readPluginEnvelope(data)
        if (message?.kind !== 'evt' || message.event !== FRAME_EVENTS.editorSelectionChanged) {
          return true
        }
        const parsed = readCustomEditorSelection(message.payload)
        if (parsed.valid) {
          hasTrailing = true
          trailing = parsed.selection
          scheduleTrailing(timestamp)
        }
        return true
      }
      const message = readPluginEnvelope(data)
      if (message?.kind !== 'evt' || message.event !== FRAME_EVENTS.editorSelectionChanged) {
        return true
      }
      const parsed = readCustomEditorSelection(message.payload)
      if (parsed.valid) {
        cancelTrailing()
        applySelection(parsed.selection)
      }
      return true
    },
    clear() {
      cancelTrailing()
      current = null
    },
    reset() {
      cancelTrailing()
      if (current !== null) {
        current = null
        options.onSelectionChange?.(null)
      }
    }
  }
}
