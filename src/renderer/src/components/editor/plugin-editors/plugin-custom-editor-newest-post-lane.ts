import { CUSTOM_EDITOR_NEWEST_POST_RATE_LIMIT } from '#shared/plugins/frames/plugin-custom-editor-bridge'
import { PANEL_MESSAGE_MAX_BYTES } from '#shared/plugins/frames/plugin-frame-bridge'
import {
  createPanelMessageBudget,
  structuredCloneMessageBytes
} from '#shared/plugins/frames/plugin-panel-message-budget'
import { PLUGIN_PROTOCOL_VERSION } from '#shared/plugins/frames/plugin-protocol'
import { isPluginJsonObject } from '#shared/plugins/manifest/plugin-json-object'

export type NewestPostLane = {
  /** True when `data` was this lane's event, kept or refused. */
  claim: (data: unknown) => boolean
  /** Commits a value still waiting for budget; call before its frame goes away. */
  commitHeld: () => void
}

/** One frame event where only the newest value counts, on its own budget: a burst commits its last. */
export function createNewestPostLane<T>({
  event,
  read,
  commit,
  now
}: {
  event: string
  /** The value to commit; undefined refuses the post. */
  read: (payload: unknown) => T | undefined
  commit: (value: T) => void
  now: () => number
}): NewestPostLane {
  const budget = createPanelMessageBudget(CUSTOM_EDITOR_NEWEST_POST_RATE_LIMIT)
  // Undefined when nothing waits; null is a value being cleared.
  let held: T | undefined
  let timer: ReturnType<typeof setTimeout> | null = null

  const commitHeld = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (held !== undefined) {
      const value = held
      held = undefined
      commit(value)
    }
  }

  const commitWithinBudget = (): void => {
    const at = now()
    if (budget.admit(at, 0) === null) {
      commitHeld()
      return
    }
    timer ??= setTimeout(
      () => {
        timer = null
        commitWithinBudget()
      },
      budget.retryAfterMs?.(at) ?? CUSTOM_EDITOR_NEWEST_POST_RATE_LIMIT.perMs
    )
  }

  return {
    claim(data) {
      if (!isPluginJsonObject(data) || data.kind !== 'evt' || data.event !== event) {
        return false
      }
      // Claimed ahead of the shared budget, so its message cap applies here.
      const admitted =
        data.orca === PLUGIN_PROTOCOL_VERSION &&
        structuredCloneMessageBytes(data) <= PANEL_MESSAGE_MAX_BYTES
      const value = admitted ? read(data.payload) : undefined
      if (value !== undefined) {
        held = value
        commitWithinBudget()
      }
      return true
    },
    commitHeld
  }
}
