import { readCustomEditorViewState } from '#shared/plugins/frames/plugin-custom-editor-bridge'
import { FRAME_EVENTS } from '#shared/plugins/frames/plugin-frame-bridge'
import { pluginEvent, type PluginEnvelope } from '#shared/plugins/frames/plugin-protocol'
import type { CustomEditorHostOptions } from './plugin-custom-editor-host-types'
import { createNewestPostLane, type NewestPostLane } from './plugin-custom-editor-newest-post-lane'

/** A custom editor's view (scroll, zoom): a burst commits only its newest view. */
export function createCustomEditorViewStateLane(
  options: Pick<CustomEditorHostOptions, 'getViewState' | 'onViewState'> & { now: () => number }
): NewestPostLane & {
  /** Hands a new frame the view its tab kept; call before the first document. */
  replay: (post: (message: PluginEnvelope) => void) => void
} {
  const lane = createNewestPostLane({
    event: FRAME_EVENTS.editorViewState,
    read: readCustomEditorViewState,
    commit: (json) => options.onViewState?.(json),
    now: options.now
  })
  return {
    ...lane,
    replay(post) {
      lane.commitHeld()
      const json = options.getViewState?.() ?? null
      if (json !== null) {
        post(pluginEvent(FRAME_EVENTS.editorViewState, json))
      }
    }
  }
}
