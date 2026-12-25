import {
  PLUGIN_INVALID_CODE,
  PLUGIN_REQUEST_FAILED_CODE,
  PluginCliError
} from '../../../shared/plugins/approval/plugin-cli-approval'
import { PANEL_MESSAGE_MAX_BYTES } from '../../../shared/plugins/frames/plugin-frame-bridge'
import type { PluginErrorCode } from '../../../shared/plugins/frames/plugin-protocol'
import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import { PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS } from '../../../shared/plugins/workers/plugin-panel-bridge-protocol'
import { assertPluginSystemEnabled, resolveDevPlugin } from './plugin-dev-event-emit'
import type { PluginDevFolderLookup, PluginDevFolderTarget } from './plugin-dev-folders'
import {
  isInvalidDiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import type { PluginPanelRequest } from '../panels/plugin-panel-bridge'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

export type PluginDevRequestService = PluginDevFolderLookup & {
  options: { isPluginSystemEnabled: () => boolean }
  findApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  panelBridge: { request(request: PluginPanelRequest): Promise<PluginJsonValue> }
}

export type PluginDevRequestResult = { pluginKey: string; name: string; result: PluginJsonValue }

/** Panel id the handler sees when `--panel` is not passed. */
export const PLUGIN_DEV_REQUEST_PANEL_ID = 'orca-cli'

function requestNextStep(code: PluginErrorCode, name: string, dev: boolean): string {
  const logs = dev
    ? 'Worker errors appear in `orca plugin logs <plugin-key>` and `orca plugin dev watch`.'
    : 'Worker errors appear in `orca plugin logs <plugin-key>`.'
  if (code === 'unknown_method') {
    const reload = dev ? '; a save restarts the worker with the new handlers' : ''
    return `Register it in the worker with orca.panels.handle('${name}', …)${reload}.`
  }
  if (code === 'timeout') {
    return "The handler did not answer in time, or threw its own timeout. When --timeout-ms passes, Orca aborts the handler's signal, but a handler that ignores it may still finish, so check its effect before retrying. Pass a larger --timeout-ms (at most 120000) or make it answer sooner."
  }
  if (code === 'unavailable') {
    return `The worker did not start or stopped. ${logs}`
  }
  return code === 'too_large'
    ? 'Return plain JSON and reduce the size, number of objects or nesting depth as indicated.'
    : logs
}

async function devPluginKey(
  service: PluginDevRequestService,
  target: PluginDevFolderTarget
): Promise<string> {
  const discovered = await resolveDevPlugin(
    service,
    target,
    'dev request only reaches development plugins'
  )
  if (isInvalidDiscoveredPlugin(discovered)) {
    throw new PluginCliError(
      PLUGIN_INVALID_CODE,
      'That plugin is invalid, so its worker cannot run.',
      {
        nextSteps: ['Run `orca plugin validate <dir>` and fix the manifest.']
      }
    )
  }
  return discovered.pluginKey
}

/** Refuses an installed plugin's request unless consent covers this exact handler. */
function assertCliRequestGrant(plugin: ValidDiscoveredPlugin, name: string): void {
  const key = plugin.pluginKey
  if (
    plugin.isDev ||
    !plugin.manifest.capabilities.some(
      (grant) => grant.kind === 'cli:request' && grant.handler === name
    )
  ) {
    // Why the hint in the message: the CLI replaces invalid_argument next steps with generic ones.
    throw new PluginCliError(
      'invalid_argument',
      `${key} does not expose ${name} to the CLI; its manifest must grant {"kind":"cli:request","handler":"${name}"}.`,
      { nextSteps: [] }
    )
  }
}

/** Parses `plugins.request` input, limited by the JSON bytes the caller sent. */
export function parseCliRequestInput(inputJson: string | undefined): PluginJsonValue | undefined {
  if (inputJson === undefined) {
    return undefined
  }
  // Why raw bytes: re-serializing can grow parsed JSON (1E21 becomes 1e+21).
  if (Buffer.byteLength(inputJson, 'utf8') > PANEL_MESSAGE_MAX_BYTES) {
    throw new PluginCliError('invalid_argument', 'Pass at most 64 KiB of JSON in --data.', {
      nextSteps: []
    })
  }
  let parsed: PluginJsonValue
  try {
    parsed = JSON.parse(inputJson)
  } catch (error) {
    throw new PluginCliError(
      'invalid_argument',
      `--data is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      { nextSteps: [] }
    )
  }
  // Why: 1e400 parses to Infinity, which JSON worker IPC turns into null but advanced IPC keeps.
  if (hasNonFiniteNumber(parsed)) {
    throw new PluginCliError(
      'invalid_argument',
      '--data has a number too large for JSON (it parses to Infinity).',
      { nextSteps: [] }
    )
  }
  return parsed
}

function hasNonFiniteNumber(value: PluginJsonValue): boolean {
  const pending: PluginJsonValue[] = [value]
  while (pending.length > 0) {
    const next = pending.pop()
    if (typeof next === 'number' && !Number.isFinite(next)) {
      return true
    }
    if (next !== null && typeof next === 'object') {
      pending.push(...(Array.isArray(next) ? next : Object.values(next)))
    }
  }
  return false
}

/** `orca plugin request` and `orca plugin dev request`: one `plugin.request` through the real panel → worker bridge. */
export async function requestPluginPanelHandler(input: {
  service: PluginDevRequestService
  target: { dev: PluginDevFolderTarget } | { installed: string }
  name: string
  input: PluginJsonValue | undefined
  panel?: string
  timeoutMs?: number
  signal?: AbortSignal
}): Promise<PluginDevRequestResult> {
  const { service, name, target } = input
  assertPluginSystemEnabled(service)
  const dev = 'dev' in target
  const key = dev ? await devPluginKey(service, target.dev) : target.installed
  const plugin = service.findApprovedPlugin(key)
  // Why isDev must match: a development folder never inherits an installed plugin's grants, nor the reverse.
  if (!plugin || plugin.isDev !== dev) {
    throw dev
      ? new PluginCliError(
          'invalid_argument',
          `${key} is not approved and enabled, so its worker cannot run.`,
          { nextSteps: ['Run `orca plugin dev load <dir>` and approve it with `--approve`.'] }
        )
      : new PluginCliError(
          'invalid_argument',
          `${key} is not installed, enabled and approved on this Orca host; check \`orca plugin list\`, and \`orca plugin enable ${key}\` to enable and approve it.`,
          { nextSteps: [] }
        )
  }
  if (!plugin.manifest.main) {
    throw new PluginCliError('invalid_argument', `${key} has no worker to answer ${name}.`, {
      nextSteps: [
        'Add "main" (a trusted-worker plugin) whose activate(orca) calls orca.panels.handle; `orca plugin create --template worker-panel` scaffolds one.'
      ]
    })
  }
  // Why no panel for installed plugins: the handler sees one fixed CLI caller, not a real panel.
  const panel = dev ? plugin.manifest.contributes.panels[0] : undefined
  try {
    const result = await service.panelBridge.request({
      pluginKey: key,
      caller: {
        id: input.panel ?? PLUGIN_DEV_REQUEST_PANEL_ID,
        surface: 'panel',
        contributionId: panel?.id ?? PLUGIN_DEV_REQUEST_PANEL_ID
      },
      name,
      // Why null: a panel's plugin.request(name) with no input reaches the handler as null.
      input: input.input ?? null,
      timeoutMs: input.timeoutMs ?? PLUGIN_PANEL_REQUEST_DEFAULT_TIMEOUT_MS,
      // Why at dispatch: an update approved meanwhile must not run a handler this version never granted.
      authorize: dev ? undefined : (reached) => assertCliRequestGrant(reached, name),
      // Why own signal: the bridge would otherwise keep a lifetime for a panel that never closes.
      signal: input.signal ?? new AbortController().signal
    })
    return { pluginKey: key, name, result }
  } catch (error) {
    if (!(error instanceof PluginHostCallError)) {
      throw error
    }
    throw new PluginCliError(
      PLUGIN_REQUEST_FAILED_CODE,
      `${key} answered ${name} with ${error.code}: ${error.message}`,
      { requestCode: error.code, nextSteps: [requestNextStep(error.code, name, dev)] }
    )
  }
}
