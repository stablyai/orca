import {
  CUSTOM_EDITOR_VIEW_STATE_MAX_CHARS,
  CUSTOM_EDITOR_VIEW_STATE_RATE_LIMIT,
  isCustomEditorViewStatePost
} from '../../../../../shared/plugins/frames/plugin-custom-editor-bridge'
import { FRAME_EVENTS } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { createPanelMessageBudget } from '../../../../../shared/plugins/frames/plugin-panel-message-budget'
import { isPluginJsonObject } from '../../../../../shared/plugins/manifest/plugin-json-object'
import {
  PLUGIN_PROTOCOL_VERSION,
  pluginEvent,
  type PluginEnvelope
} from '../../../../../shared/plugins/frames/plugin-protocol'
import type { CustomEditorHostOptions } from './plugin-custom-editor-host-types'

/** A custom editor's view (scroll, zoom) on its own budget: a burst commits only its newest view. */
export function createCustomEditorViewStateLane(
  options: Pick<CustomEditorHostOptions, 'getViewState' | 'onViewState'> & { now: () => number }
): {
  /** True when `data` was a view post, kept or refused. */
  claim: (data: unknown) => boolean
  /** Commits a view still waiting for budget; call before its frame goes away. */
  commitHeld: () => void
  /** Hands a new frame the view its tab kept; call before the first document. */
  replay: (post: (message: PluginEnvelope) => void) => void
} {
  const budget = createPanelMessageBudget(CUSTOM_EDITOR_VIEW_STATE_RATE_LIMIT)
  // Undefined when nothing waits; null is a view being cleared.
  let held: string | null | undefined
  let timer: ReturnType<typeof setTimeout> | null = null

  const commitHeld = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (held !== undefined) {
      const json = held
      held = undefined
      options.onViewState?.(json)
    }
  }

  const commitWithinBudget = (): void => {
    const at = options.now()
    if (budget.admit(at, 0) === null) {
      commitHeld()
      return
    }
    timer ??= setTimeout(
      () => {
        timer = null
        commitWithinBudget()
      },
      budget.retryAfterMs?.(at) ?? CUSTOM_EDITOR_VIEW_STATE_RATE_LIMIT.perMs
    )
  }

  return {
    claim(data) {
      if (!isCustomEditorViewStatePost(data) || !isPluginJsonObject(data)) {
        return false
      }
      const json = data.payload
      const fits =
        json === null ||
        (typeof json === 'string' && json.length <= CUSTOM_EDITOR_VIEW_STATE_MAX_CHARS)
      if (fits && data.orca === PLUGIN_PROTOCOL_VERSION) {
        held = json
        commitWithinBudget()
      }
      return true
    },
    commitHeld,
    replay(post) {
      commitHeld()
      const json = options.getViewState?.() ?? null
      if (json !== null) {
        post(pluginEvent(FRAME_EVENTS.editorViewState, json))
      }
    }
  }
}
