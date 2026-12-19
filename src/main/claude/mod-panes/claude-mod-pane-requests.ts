import type {
  AgentSessionModClientAddress,
  AgentSessionModPaneOperation,
  AgentSessionModPaneResult,
  AgentSessionModSurface
} from '../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { isProviderRecord } from '../../provider-process/provider-json-record'
import type { ClaudeRawControlRequest } from '../sdk-transport/claude-ui-control-request'
import { CLAUDE_MOD_ASKS } from './claude-mod-asks'

export const CLAUDE_MOD_CLIENT_IDS: Record<AgentSessionModSurface, string> = {
  desktop: 'orca-desktop',
  mobile: 'orca-mobile'
}
// Until a reader measures itself; each render sends its own size.
const ATTACH_VIEWPORTS = {
  desktop: { columns: 60, rows: 40, isFullscreen: true },
  mobile: { columns: 44, rows: 40, isFullscreen: true }
}
// The elements Orca draws; the CLI sends an empty Box in place of one a surface leaves out.
const DRAWS = ['Input', 'Select', 'Progress', 'Theme']

export function claudeModAttachRequest(
  surface: AgentSessionModSurface,
  answersAsks: boolean
): ClaudeRawControlRequest {
  return {
    subtype: 'ui_attach',
    surface,
    client_id: CLAUDE_MOD_CLIENT_IDS[surface],
    viewport: ATTACH_VIEWPORTS[surface],
    draws: DRAWS,
    ...(answersAsks ? { answers: CLAUDE_MOD_ASKS } : {})
  }
}

function clientAddress(address: AgentSessionModClientAddress): Record<string, unknown> {
  return {
    plugin: address.plugin,
    client: address.client,
    module: address.module,
    component: address.component,
    instance_id: address.instanceId
  }
}

function readClientModules(answer: Record<string, unknown>): Record<string, string> | undefined {
  return isProviderRecord(answer.client_modules)
    ? Object.fromEntries(
        Object.entries(answer.client_modules).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    : undefined
}

export function readClaudeModPaneAnswer(
  action: AgentSessionModPaneOperation['action'],
  answer: unknown
): AgentSessionModPaneResult {
  const record = isProviderRecord(answer) ? answer : null
  if (action === 'client-module') {
    return { status: 'ok', module: answer }
  }
  if (action === 'client-message' || action === 'client-press') {
    return {
      status: 'ok',
      handled: record?.handled === true,
      ...(isProviderRecord(record?.props) ? { props: record.props } : {})
    }
  }
  if (action !== 'render' && action !== 'render-site') {
    return { status: 'ok' }
  }
  const clientModules = record ? readClientModules(record) : undefined
  return {
    status: 'ok',
    tree: record?.tree,
    ...(clientModules ? { clientModules } : {}),
    ...(action === 'render-site' ? { hooked: record?.hooked === true } : {}),
    ...(action === 'render-site' && isProviderRecord(record?.props) ? { props: record.props } : {})
  }
}

/** Claude Code's control request for what a reader asks of a drawing. */
export function claudeModPaneRequest(
  operation: Exclude<AgentSessionModPaneOperation, { action: 'answer' | 'claim' }>,
  pressId?: string
): ClaudeRawControlRequest {
  const surface = ('surface' in operation ? operation.surface : undefined) ?? 'desktop'
  const client_id = CLAUDE_MOD_CLIENT_IDS[surface]
  switch (operation.action) {
    case 'render':
      return {
        subtype: 'ui_render',
        surface,
        client_id,
        component: 'Pane',
        instance_id: operation.paneId,
        props: {
          bodyColumns: operation.columns,
          placement: 'dock',
          scroll: { offset: 0, bodyRows: operation.rows }
        },
        viewport: { columns: operation.columns, rows: operation.rows, isFullscreen: true }
      }
    case 'render-site':
      return {
        subtype: 'ui_render',
        surface,
        client_id,
        component: operation.component,
        instance_id: operation.instanceId,
        props: operation.props,
        viewport: { columns: operation.columns, rows: operation.rows, isFullscreen: true }
      }
    case 'press':
      return {
        subtype: 'ui_press',
        plugin: operation.plugin,
        handle: operation.handle,
        ...(operation.key === undefined ? {} : { key: operation.key }),
        ...(operation.href === undefined ? {} : { href: operation.href }),
        ...(pressId === undefined ? {} : { press_id: pressId }),
        surface,
        client_id
      }
    case 'input':
    case 'select':
      return {
        subtype: operation.action === 'input' ? 'ui_input' : 'ui_select',
        plugin: operation.plugin,
        handle: operation.handle,
        ...(operation.key === undefined ? {} : { key: operation.key }),
        ...(operation.action === 'input' ? { kind: operation.kind } : {}),
        value: operation.value,
        component: operation.component ?? 'Pane',
        instance_id: operation.paneId,
        surface
      }
    case 'client-module':
      return { subtype: 'ui_client_module', plugin: operation.plugin }
    case 'client-message':
      return {
        subtype: 'ui_message',
        ...clientAddress(operation),
        element: operation.client,
        data: operation.data,
        surface,
        client_id
      }
    case 'client-press':
      return {
        subtype: 'ui_client_press',
        ...clientAddress(operation),
        element: operation.element,
        event: operation.event,
        surface,
        client_id
      }
    case 'close':
      return { subtype: 'ui_close', id: operation.paneId }
    case 'show':
      return { subtype: 'ui_pane_show', id: operation.paneId }
    case 'focus':
      return { subtype: 'ui_pane_focus', id: operation.paneId, surface }
  }
}
