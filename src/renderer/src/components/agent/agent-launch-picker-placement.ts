import { AGENT_PICKER_FOOTER_ROW_HEIGHT, SWITCHER_GEOMETRY } from './AgentPickerAgentRail'

/** Below this much room under the field, the picker opens above it instead. */
const AGENT_LAUNCH_PICKER_MIN_HEIGHT = 240
/** A leading choice row, which sits over the tabs and takes its room from the model list. */
const AGENT_LAUNCH_PICKER_LEADING_ROW_HEIGHT = 40

export type AgentLaunchPickerPlacement = {
  side: 'top' | 'bottom'
  maxHeight: number
  boundary?: HTMLElement
}

/** Picks the side from the field's position alone, so async pane content cannot flip it between opens. */
export function agentLaunchPickerPlacement(
  trigger: Pick<DOMRect, 'top' | 'bottom'>,
  viewportHeight: number,
  gap: number,
  leadingRows = 0,
  switcher = false
): AgentLaunchPickerPlacement {
  const below = Math.floor(viewportHeight - trigger.bottom - gap)
  const above = Math.floor(trigger.top - gap)
  // Bot setup adds permissions below the effort bar. Prefer six whole rows if either side fits.
  const body = switcher
    ? SWITCHER_GEOMETRY.body + AGENT_PICKER_FOOTER_ROW_HEIGHT + 2
    : AGENT_LAUNCH_PICKER_MIN_HEIGHT
  const minHeight = body + leadingRows * AGENT_LAUNCH_PICKER_LEADING_ROW_HEIGHT
  return below >= minHeight || below >= above
    ? { side: 'bottom', maxHeight: Math.max(below, 0) }
    : { side: 'top', maxHeight: Math.max(above, 0) }
}

export function readAgentLaunchPickerPlacement(
  trigger: HTMLElement,
  gap: number,
  inline?: boolean,
  leadingRows = 0,
  switcher = false
): AgentLaunchPickerPlacement {
  const boundary = inline ? trigger.closest<HTMLElement>('[data-slot="dialog-content"]') : null
  const rect = trigger.getBoundingClientRect()
  // The inline switcher sits just above the form footer.
  return boundary
    ? { side: 'top', maxHeight: window.innerHeight, boundary }
    : agentLaunchPickerPlacement(rect, window.innerHeight, gap, leadingRows, switcher)
}
