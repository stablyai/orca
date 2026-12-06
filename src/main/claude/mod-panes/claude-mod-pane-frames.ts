import {
  AGENT_SESSION_MOD_PANE_ID_PATTERN,
  type AgentSessionModPane,
  type AgentSessionModPaneRoster
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { isProviderRecord } from '../../provider-process/provider-json-record'

/** The CLI draws mod panes for a surface that attaches; it lists this in `initialize`. */
export const CLAUDE_UI_SURFACE_CAPABILITY = 'ui_surface_v1'

function paneId(value: unknown): string | null {
  return typeof value === 'string' && AGENT_SESSION_MOD_PANE_ID_PATTERN.test(value) ? value : null
}

function readPane(value: unknown): AgentSessionModPane | null {
  if (!isProviderRecord(value)) {
    return null
  }
  const id = paneId(value.id)
  if (id === null) {
    return null
  }
  const title = typeof value.title === 'string' && value.title.trim() ? value.title : id
  const plugin = typeof value.plugin === 'string' ? value.plugin : ''
  return { id, title, plugin }
}

/** The pane roster from a `ui_panes` push or the `ui_panes` request's answer. */
export function readClaudeModPaneRoster(value: unknown): AgentSessionModPaneRoster | null {
  if (!isProviderRecord(value) || !Array.isArray(value.panes)) {
    return null
  }
  const panes = value.panes.flatMap((entry) => readPane(entry) ?? [])
  const listed = (id: unknown): string | null => {
    const known = paneId(id)
    return known !== null && panes.some((pane) => pane.id === known) ? known : null
  }
  return {
    panes,
    shownId: listed(value.shown_id),
    focusedId: listed(value.focused_id),
    focusRequestedId: listed(value.focus_requested_id)
  }
}

export function isClaudeModPaneRosterFrame(message: Record<string, unknown>): boolean {
  return message.type === 'system' && message.subtype === 'ui_panes'
}

/** The panes a `ui_invalidate` push asks to draw again: null for all; undefined when it is not one
 *  for panes. */
export function readClaudeModPaneInvalidation(
  message: Record<string, unknown>
): string[] | null | undefined {
  if (
    message.type !== 'system' ||
    message.subtype !== 'ui_invalidate' ||
    message.event !== 'ui.render'
  ) {
    return undefined
  }
  if (!Array.isArray(message.instances)) {
    return null
  }
  return message.instances.flatMap((entry) =>
    isProviderRecord(entry) && entry.component === 'Pane' ? (paneId(entry.instance_id) ?? []) : []
  )
}
