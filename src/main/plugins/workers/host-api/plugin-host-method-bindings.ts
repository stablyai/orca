import { z } from 'zod'
import {
  isPluginHostMethodName,
  PLUGIN_HOST_API,
  PLUGIN_HOST_METHOD_NAMES,
  type PluginHostMethodName,
  type PluginJsonValue
} from '../../../../shared/plugins/workers/plugin-host-api'
import { pluginGrantedWorkspaceContext } from '#shared/plugins/events/plugin-granted-event-payload'
import {
  projectPluginWorkspaceAgents,
  pluginFrameWorkspaceContext,
  projectPluginWorkspaceContext,
  type PluginActiveTab,
  type PluginAgentStatusRow,
  type PluginWorkspaceTerminal
} from './plugin-workspace-projection'
import type { PluginHostCallScope } from './plugin-host-call-scope'
import type { PluginDataArea } from '../../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import {
  PLUGIN_PANEL_BRIDGE_HANDLERS,
  type PluginPanelBridgeServices
} from './plugin-host-panel-method-bindings'
import { bind, type BoundPluginHostMethod } from './plugin-host-method-bind'
import type { PluginHostRendererActions } from '../../view/plugin-host-renderer-actions'
import {
  PLUGIN_STATUS_BAR_HANDLERS,
  type PluginStatusBarServices
} from './plugin-host-status-bar-method-bindings'
import { PLUGIN_WORKSPACE_ACTION_HANDLERS } from './plugin-host-workspace-method-bindings'
import { PLUGIN_TERMINAL_ACTION_HANDLERS } from './plugin-host-terminal-method-bindings'
import { PLUGIN_WORKSPACE_CREATE_HANDLERS } from './plugin-host-workspace-create-bindings'
import { PLUGIN_AUTOMATION_HANDLERS } from './plugin-host-automation-bindings'
import { PLUGIN_AGENT_HISTORY_HANDLERS } from './plugin-host-agent-history-bindings'
import { PLUGIN_PROJECT_VISIBILITY_HANDLERS } from './plugin-host-project-visibility-binding'
import {
  pluginHostRpc as rpc,
  pluginWorkspaceSelector as workspaceSelector,
  type PluginRuntimeRpc
} from './plugin-host-runtime-call'
import type { PluginAppearanceService } from '../../appearance/plugin-appearance-service'
import type { PluginEditorTypographySource } from '../../appearance/plugin-editor-typography'
import { PluginHostCallError } from './plugin-host-call-scope'
import type { PluginWslHosts } from './plugin-wsl-hosts'
import type {
  PluginActionConfirmation,
  PluginConfirmationSubject
} from '../../consent/plugin-confirmation-subject'

export type PluginWorktreeContext = {
  worktreeId: string
  /** Host-qualified identity key, which `workspace.list` ids carry; absent without one. */
  identityKey?: string
  branch: string
  displayName: string
}

/** Desktop-only sinks for frame methods and host confirmations; absent in headless serve. */
export type PluginDesktopFrameServices = {
  /** Asks the person in the calling frame's window, else Orca's focused or first window. */
  confirm(
    pluginId: string,
    subject: PluginConfirmationSubject,
    scope: PluginHostCallScope
  ): Promise<PluginActionConfirmation>
  openExternal(
    pluginId: string,
    url: string,
    scope: PluginHostCallScope
  ): Promise<{ opened: boolean; reason?: 'cancelled' | 'consent-unavailable' }>
  /** False when the person cancelled the dialog. */
  saveFile(
    pluginId: string,
    input: { suggestedName?: string; mimeType?: string; data: string | ArrayBuffer | Uint8Array },
    scope: PluginHostCallScope
  ): Promise<boolean>
}

type MaybePromise<T> = T | Promise<T>

export type PluginHostServices = {
  appearance?: PluginAppearanceService | null
  /** This Orca's own editor settings; absent where no profile is loaded (relay conformance). */
  editorTypography?: PluginEditorTypographySource | null
  resolveActiveWorktreeContext(): Promise<PluginWorktreeContext | null>
  listWorktreeTerminals(worktreeId: string): Promise<PluginWorkspaceTerminal[]>
  /** The tab in front of the workspace; absent where no window publishes tabs. */
  readActiveTab?(worktreeId: string): PluginActiveTab | null
  listAgentStatuses(): readonly PluginAgentStatusRow[]
  /** The title of the orchestration task each pane runs, by pane key (`tabId:leafId`); absent
   *  where no runtime dispatches tasks. */
  listAgentTaskTitles?(): ReadonlyMap<string, string>
  sendTerminalText(
    terminalId: string,
    action: { text: string; enter: boolean }
  ): Promise<{ accepted: boolean }>
  dispatchPluginNotification(input: {
    pluginId: string
    title: string
    body?: string
  }): Promise<{ delivered: boolean }>
  storage: {
    get(pluginId: string, key: string): PluginJsonValue | undefined
    set(
      pluginId: string,
      key: string,
      value: PluginJsonValue
    ): { ok: true } | { ok: false; error: string }
    delete(pluginId: string, key: string): void
    keys(pluginId: string): string[]
  }
  secrets: {
    get(
      pluginId: string,
      key: string,
      scope: PluginHostCallScope
    ): MaybePromise<{ ok: true; value: string | null } | { ok: false; error: string }>
    set(
      pluginId: string,
      key: string,
      value: string,
      scope: PluginHostCallScope
    ): MaybePromise<{ ok: true } | { ok: false; error: string }>
    delete(pluginId: string, key: string, scope: PluginHostCallScope): MaybePromise<void>
    protection(): 'os-keyring' | 'unavailable'
  }
  desktop?: PluginDesktopFrameServices | null
  /** The plugin's open panels and its worker; absent where no panel host runs. */
  panels?: PluginPanelBridgeServices | null
  /** Absent where no Orca window draws a status bar. */
  statusBar?: PluginStatusBarServices | null
  /** The runtime methods the `orca` CLI calls, for workspace actions; absent without a runtime. */
  runtimeRpc?: PluginRuntimeRpc | null
  /** Orca's window, for actions only it can take; absent in headless serve. */
  renderer?: PluginHostRendererActions | null
  /** This computer's WSL hosts, which `workspace.list` also reads; absent outside the desktop app. */
  wslHosts?: PluginWslHosts | null
  /** Asks the person before the plugin acts; absent where nobody can be asked (headless serve).
   *  Re-checks the plugin's approval once the person answers. */
  confirm?: PluginDesktopFrameServices['confirm'] | null
  settings: {
    getAll(pluginId: string): Record<string, PluginJsonValue>
    set(
      pluginId: string,
      key: string,
      value: PluginJsonValue
    ): { ok: true } | { ok: false; error: string }
  }
}

const api = PLUGIN_HOST_API

const worktreeShowAnswer = z.object({ worktree: z.object({ id: z.string() }) })
const OK = { ok: true } as const

const HANDLERS: Record<PluginHostMethodName, BoundPluginHostMethod> = {
  'appearance.read': bind(api['appearance.read'], async (_params, { services }) => {
    if (!services.appearance) {
      throw new PluginHostCallError('unavailable', 'desktop appearance service is unavailable')
    }
    return services.appearance.read()
  }),
  'appearance.apply': bind(
    api['appearance.apply'],
    async (params, { pluginId, services, scope }) => {
      if (!services.appearance) {
        throw new PluginHostCallError('unavailable', 'desktop appearance service is unavailable')
      }
      return services.appearance.apply(pluginId, params, scope)
    }
  ),
  'editor.readTypography': bind(api['editor.readTypography'], async (_params, { services }) => {
    if (!services.editorTypography) {
      throw new PluginHostCallError('unavailable', 'editor settings are unavailable on this host')
    }
    return services.editorTypography.read()
  }),
  'workspace.readContext': bind(
    api['workspace.readContext'],
    async (_params, { services, surface, grantedCapabilities }) => {
      const context = await services.resolveActiveWorktreeContext()
      // A remote host may be unreachable; its workspace context still exists, so omit only its terminals.
      const terminals = context
        ? await services.listWorktreeTerminals(context.worktreeId).catch(() => [])
        : []
      const tab = context ? (services.readActiveTab?.(context.worktreeId) ?? null) : null
      const projected = pluginGrantedWorkspaceContext(
        projectPluginWorkspaceContext(context, terminals, {
          tab,
          agentStatuses: tab ? services.listAgentStatuses() : []
        }),
        grantedCapabilities
      )
      return surface === 'worker' ? projected : pluginFrameWorkspaceContext(projected)
    }
  ),
  'agents.list': bind(api['agents.list'], async (params, { services, scope }) => {
    const worktreeId = params?.workspaceId
      ? worktreeShowAnswer.parse(
          await rpc(services)(
            'worktree.show',
            { worktree: workspaceSelector(params.workspaceId), matchFolderWorkspaces: true },
            scope.signal ? { signal: scope.signal } : {}
          )
        ).worktree.id
      : (await services.resolveActiveWorktreeContext())?.worktreeId
    if (!worktreeId) {
      return { agents: [] }
    }
    const terminals = await services.listWorktreeTerminals(worktreeId).catch(() => [])
    return {
      agents: projectPluginWorkspaceAgents(
        worktreeId,
        terminals,
        services.listAgentStatuses(),
        // Only read when the workspace has agents: it reads the orchestration database.
        () => services.listAgentTaskTitles?.() ?? new Map()
      )
    }
  }),
  'terminal.sendText': bind(api['terminal.sendText'], async (params, { services, scope }) => {
    const context = await services.resolveActiveWorktreeContext()
    if (!context) {
      throw new Error('no active worktree is available for terminal input')
    }
    // Handles outlive focus changes; revalidate current workspace membership before terminal input.
    const terminals = await services.listWorktreeTerminals(context.worktreeId)
    if (!terminals.some((terminal) => terminal.id === params.terminalId)) {
      throw new Error('terminal is outside the active worktree')
    }
    const { text, enter } = params
    scope.assertActive()
    const result = await services.sendTerminalText(params.terminalId, { text, enter })
    return { accepted: result.accepted }
  }),
  'notifications.show': bind(api['notifications.show'], async (params, { pluginId, services }) =>
    services.dispatchPluginNotification({ pluginId, title: params.title, body: params.body })
  ),
  'storage.get': bind(api['storage.get'], async ({ key }, { pluginId, services }) => ({
    value: services.storage.get(pluginId, key) ?? null
  })),
  'storage.set': bind(api['storage.set'], async ({ key, value }, { pluginId, services }) =>
    changed(
      services,
      pluginId,
      'storage',
      key,
      okOrThrow(services.storage.set(pluginId, key, value))
    )
  ),
  'storage.delete': bind(api['storage.delete'], async ({ key }, { pluginId, services }) => {
    services.storage.delete(pluginId, key)
    return changed(services, pluginId, 'storage', key, OK)
  }),
  'storage.keys': bind(api['storage.keys'], async (_params, { pluginId, services }) => ({
    keys: services.storage.keys(pluginId)
  })),
  'secrets.get': bind(api['secrets.get'], async ({ key }, { pluginId, services, scope }) => {
    const result = await services.secrets.get(pluginId, key, scope)
    scope.assertActive()
    if (!result.ok) {
      throw new Error(result.error)
    }
    return { value: result.value }
  }),
  'secrets.set': bind(api['secrets.set'], async ({ key, value }, { pluginId, services, scope }) =>
    okOrThrow(await services.secrets.set(pluginId, key, value, scope))
  ),
  'secrets.delete': bind(api['secrets.delete'], async ({ key }, { pluginId, services, scope }) => {
    await services.secrets.delete(pluginId, key, scope)
    return OK
  }),
  'secrets.protection': bind(api['secrets.protection'], async (_params, { services }) => ({
    status: services.secrets.protection()
  })),
  'settings.get': bind(api['settings.get'], async (_params, { pluginId, services }) => ({
    settings: services.settings.getAll(pluginId)
  })),
  'settings.set': bind(api['settings.set'], async ({ key, value }, { pluginId, services }) =>
    changed(
      services,
      pluginId,
      'settings',
      key,
      okOrThrow(services.settings.set(pluginId, key, value))
    )
  ),
  'shell.openExternal': bind(
    api['shell.openExternal'],
    async ({ url }, { pluginId, services, scope }) =>
      requireDesktop(services).openExternal(pluginId, url, scope)
  ),
  'files.saveAs': bind(api['files.saveAs'], async (params, { pluginId, services, scope }) => {
    const saved = await requireDesktop(services).saveFile(pluginId, params, scope)
    return { status: saved ? ('saved' as const) : ('cancelled' as const) }
  }),
  ...PLUGIN_PANEL_BRIDGE_HANDLERS,
  ...PLUGIN_STATUS_BAR_HANDLERS,
  ...PLUGIN_WORKSPACE_ACTION_HANDLERS,
  ...PLUGIN_PROJECT_VISIBILITY_HANDLERS,
  ...PLUGIN_TERMINAL_ACTION_HANDLERS,
  ...PLUGIN_WORKSPACE_CREATE_HANDLERS,
  ...PLUGIN_AUTOMATION_HANDLERS,
  ...PLUGIN_AGENT_HISTORY_HANDLERS
}

function requireDesktop(services: PluginHostServices): PluginDesktopFrameServices {
  if (!services.desktop) {
    throw new Error('this method is only available in the Orca desktop app')
  }
  return services.desktop
}

/** Tells the plugin's panels and worker after a write lands. */
function changed<T>(
  services: PluginHostServices,
  pluginId: string,
  area: PluginDataArea,
  key: string,
  result: T
): T {
  services.panels?.dataChanged(pluginId, area, key)
  return result
}

function okOrThrow(result: { ok: true } | { ok: false; error: string }): typeof OK {
  if (!result.ok) {
    throw new Error(result.error)
  }
  return OK
}

// Why: adding a facade schema without a binding must fail at module load,
// before a plugin can observe transport-specific behavior.
for (const name of PLUGIN_HOST_METHOD_NAMES) {
  if (HANDLERS[name].spec !== PLUGIN_HOST_API[name]) {
    throw new Error(`plugin host API binding for ${name} uses another method's spec`)
  }
}

export function getBoundPluginHostMethod(name: string): BoundPluginHostMethod | null {
  return isPluginHostMethodName(name) ? HANDLERS[name] : null
}
