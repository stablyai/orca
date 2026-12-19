import {
  AGENT_SESSION_MOD_PANE_ID_PATTERN,
  AGENT_SESSION_MOD_SITE_COMPONENTS,
  type AgentSessionModPane,
  type AgentSessionModPaneRoster,
  type AgentSessionModPlacedRow,
  type AgentSessionModSite,
  type AgentSessionModStatusLine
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

const MAX_LINE = 2_000

export type ClaudeModInvalidation = {
  paneIds: string[] | null
  sites: AgentSessionModSite[] | null
}

function readSite(entry: Record<string, unknown>): AgentSessionModSite | null {
  const component = AGENT_SESSION_MOD_SITE_COMPONENTS.find((name) => name === entry.component)
  return component && typeof entry.instance_id === 'string'
    ? { component, instanceId: entry.instance_id }
    : null
}

/** What a `ui_invalidate` push asks to draw again: null for all; undefined when it is not one for
 *  drawings. */
export function readClaudeModPaneInvalidation(
  message: Record<string, unknown>
): ClaudeModInvalidation | undefined {
  if (
    message.type !== 'system' ||
    message.subtype !== 'ui_invalidate' ||
    message.event !== 'ui.render'
  ) {
    return undefined
  }
  if (!Array.isArray(message.instances)) {
    return { paneIds: null, sites: null }
  }
  const instances = message.instances.filter(isProviderRecord)
  return {
    paneIds: instances.flatMap((entry) =>
      entry.component === 'Pane' ? (paneId(entry.instance_id) ?? []) : []
    ),
    sites: instances.flatMap((entry) => readSite(entry) ?? [])
  }
}

const MAX_PLACED_ROWS = 200

/** Every row mods placed in the conversation, from a `ui_placed` push. */
export function readClaudeModPlacedRows(
  message: Record<string, unknown>
): Omit<AgentSessionModPlacedRow, 'at'>[] | null {
  if (
    message.type !== 'system' ||
    message.subtype !== 'ui_placed' ||
    !Array.isArray(message.rows)
  ) {
    return null
  }
  return message.rows
    .filter(isProviderRecord)
    .flatMap(({ plugin, id, request_id: requestId, after_uuid: afterUuid }) =>
      typeof plugin === 'string' && typeof id === 'string' && typeof requestId === 'string'
        ? [{ plugin, id, requestId, afterUuid: typeof afterUuid === 'string' ? afterUuid : null }]
        : []
    )
    .slice(-MAX_PLACED_ROWS)
}

function readPluginLine(
  message: Record<string, unknown>,
  subtype: string
): AgentSessionModStatusLine | null {
  return message.type === 'system' &&
    message.subtype === subtype &&
    typeof message.plugin === 'string' &&
    message.plugin !== ''
    ? {
        plugin: message.plugin,
        text: typeof message.text === 'string' ? message.text.trim().slice(0, MAX_LINE) : ''
      }
    : null
}

/** A mod's `$.ui.status`; empty text clears its line. */
export function readClaudeModStatus(
  message: Record<string, unknown>
): AgentSessionModStatusLine | null {
  return readPluginLine(message, 'ui_status')
}

export function readClaudeModToast(
  message: Record<string, unknown>
): (AgentSessionModStatusLine & { timeoutMs: number | null }) | null {
  const line = readPluginLine(message, 'ui_toast')
  return line?.text
    ? {
        ...line,
        timeoutMs: Number.isFinite(message.timeout_ms) ? Number(message.timeout_ms) : null
      }
    : null
}
