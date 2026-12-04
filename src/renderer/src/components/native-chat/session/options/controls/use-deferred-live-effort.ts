import { useCallback, useEffect, useRef } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

type DeferredLiveEffort = { model: string; effort: string; written: boolean }

/**
 * A level picked together with a model the live session hasn't switched to yet. The session
 * publishes that model's levels with it, so the level is set once they offer it. The latest pick wins.
 */
export function useDeferredLiveEffort(
  model: SessionOptionDescriptor,
  options: readonly SessionOptionDescriptor[],
  pendingIds: ReadonlySet<string>,
  set: (descriptor: SessionOptionDescriptor, value: SessionOptionValue) => void
): (model: string | null, effort?: string) => void {
  // A ref, not state: nothing renders from it, and it settles only as the session reports back.
  const deferred = useRef<DeferredLiveEffort | null>(null)
  useEffect(() => {
    const waiting = deferred.current
    if (!waiting) {
      return
    }
    // Why wait out the write: the pill shows the picked model before the session reports its levels.
    if (pendingIds.has(model.id)) {
      waiting.written = true
      return
    }
    if ((model.fallbackModel ?? model.kind.currentValue) !== waiting.model) {
      // A write that settled on another model (refused or replaced) drops the level.
      if (waiting.written) {
        deferred.current = null
      }
      return
    }
    const effort = options.find((option) => option.id === 'effort')
    if (!effort || effort.kind.type !== 'select') {
      // The picked model's levels haven't arrived yet.
      return
    }
    deferred.current = null
    if (
      effort.settable &&
      effort.kind.currentValue !== waiting.effort &&
      effort.kind.choices.some((choice) => choice.value === waiting.effort)
    ) {
      set(effort, waiting.effort)
    }
  }, [model, options, pendingIds, set])
  // Null cancels: any later model or level pick replaces a level still waiting.
  return useCallback((nextModel: string | null, effort?: string) => {
    deferred.current = nextModel && effort ? { model: nextModel, effort, written: false } : null
  }, [])
}
