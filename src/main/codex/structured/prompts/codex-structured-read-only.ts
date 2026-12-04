// A read-only Codex session (a bot's look-around or tidy-up): no MCP servers, plugins or web search, and every
// approval answered by the host from Orca's allow-list instead of asking a person nobody is watching.
import { isPlainObject } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  codexCommandShells,
  lookAroundShellDecision,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../../../bots/bot-look-around-policy'
import { unwrapCodexPowerShell } from '../../../bots/bot-look-around-shell-syntax'
import type {
  CodexAppServerConnection,
  CodexAppServerServerRequest
} from '../../app-server/codex-app-server-connection-types'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD,
  CODEX_MCP_ELICITATION_METHOD,
  CODEX_USER_INPUT_METHOD
} from './codex-prompt-registry'

/** A reply-only run's tools and configured hooks, off for its thread. */
const REPLY_ONLY_FEATURES_OFF = Object.fromEntries(
  [
    'hooks',
    'shell_tool',
    'unified_exec',
    'view_image',
    'image_generation',
    'apps',
    'browser_use',
    'in_app_browser',
    'computer_use',
    'multi_agent',
    'memories'
  ].map((feature) => [`features.${feature}`, false])
)

/** Plugins, web search and, for a reply-only run, every tool off. MCP servers are turned off once
 *  the app-server says which it has (`codexReadOnlyMcpOff`). */
export function codexReadOnlyThreadConfig(
  mode: ReadOnlySessionMode = 'look-around'
): Record<string, unknown> {
  return {
    'features.plugins': false,
    web_search: 'disabled',
    // On Windows, disable login shells so Codex wraps PowerShell commands with -NoProfile.
    ...(process.platform === 'win32' ? { allow_login_shell: false } : {}),
    ...(mode === 'reply-only' ? REPLY_ONLY_FEATURES_OFF : {})
  }
}

const MCP_NOT_OFF =
  "Orca couldn't turn off this Codex's MCP servers, so it won't start a read-only run with them."
/**
 * Codex's config layers by whether a thread's own config wins over them. Codex applies a thread's
 * `config` after the launch's `-c` flags in one session-flags layer (precedence 30), then layers
 * by precedence, merging key by key: packaged defaults -10, MDM 0, system 10, enterprise-managed 15,
 * user 20/21 and project 25 sit under it; only the legacy managed layers (40, 50) sit over it, so
 * a server one of those turns on stays on. A layer type Codex adds later is neither, so it proves
 * nothing. (codex-rs: ConfigLayerSource::precedence, ConfigManager::load_with_validation.)
 */
const LAYERS_UNDER_THREAD: ReadonlySet<string> = new Set([
  'packagedDefaults',
  'mdm',
  'system',
  'enterpriseManaged',
  'user',
  'project',
  'sessionFlags'
])
const LAYERS_OVER_THREAD: ReadonlySet<string> = new Set([
  'legacyManagedConfigTomlFromFile',
  'legacyManagedConfigTomlFromMdm'
])
const SERVER_NAME = /^[A-Za-z0-9_-]+$/
const CONFIG_READ_TIMEOUT_MS = 10_000

function layerType(origin: unknown): string | null {
  const name = isPlainObject(origin) ? origin.name : undefined
  return isPlainObject(name) && typeof name.type === 'string' ? name.type : null
}

/**
 * Evidence that a thread's `mcp_servers.<name>.enabled = false` turns each of `names` off. The name
 * can be written as a key; `origins` (`config/read`'s map of each effective key to the layer it
 * came from) names a layer for some key of the server, so the read covers it; every such layer is
 * one Codex knows; and its `enabled`, if a layer sets it, comes from one a thread's config wins
 * over. Keys merge one by one, so only a layer over the thread that sets `enabled` itself keeps the
 * server on. Anything else (no layers for it, an unknown layer) declines.
 */
export function codexThreadCanTurnOff(
  names: readonly string[],
  origins: Record<string, unknown>
): boolean {
  return names.every((name) => {
    if (!SERVER_NAME.test(name)) {
      return false
    }
    const prefix = `mcp_servers.${name}.`
    const layers = Object.entries(origins)
      .filter(([key]) => key.startsWith(prefix))
      .map(([, origin]) => layerType(origin))
    if (
      layers.length === 0 ||
      !layers.every(
        (type) => type && (LAYERS_UNDER_THREAD.has(type) || LAYERS_OVER_THREAD.has(type))
      )
    ) {
      return false
    }
    const enabledFrom = origins[`${prefix}enabled`]
    return enabledFrom === undefined || LAYERS_UNDER_THREAD.has(layerType(enabledFrom) ?? '')
  })
}

/**
 * `enabled = false` for every MCP server in the effective config this app-server reads from `cwd`
 * (every layer Codex loads: user, system, managed, every project between cwd and its root, and the
 * launch's `-c` flags): there is no one switch for all of them, and a tool marked read-only would
 * otherwise run without an approval to refuse. Throws when that can't be read, or when the read
 * doesn't show a thread's own config winning over each server's layers, so the run doesn't start.
 */
export async function codexReadOnlyMcpOff(
  connection: Pick<CodexAppServerConnection, 'request'>,
  cwd: string
): Promise<Record<string, false>> {
  let response: unknown
  try {
    response = await connection.request(
      'config/read',
      { cwd },
      { timeoutMs: CONFIG_READ_TIMEOUT_MS }
    )
  } catch {
    throw new Error(MCP_NOT_OFF)
  }
  const config = isPlainObject(response) ? response.config : undefined
  const origins = isPlainObject(response) ? response.origins : undefined
  if (!isPlainObject(config) || !isPlainObject(origins)) {
    throw new Error(MCP_NOT_OFF)
  }
  const servers = config.mcp_servers ?? {}
  if (!isPlainObject(servers)) {
    throw new Error(MCP_NOT_OFF)
  }
  const names = Object.keys(servers)
  if (!codexThreadCanTurnOff(names, origins)) {
    throw new Error(MCP_NOT_OFF)
  }
  return Object.fromEntries(names.map((name) => [`mcp_servers.${name}.enabled`, false as const]))
}

function requestedCommand(params: unknown): string | null {
  if (typeof params !== 'object' || params === null || !('command' in params)) {
    return null
  }
  // An argv array can't be rejoined faithfully (a space inside one argument would read as two
  // words to the check), so only a command string is judged; anything else is declined.
  if (typeof params.command !== 'string') {
    return null
  }
  // On Windows the command arrives inside Codex's PowerShell wrapper; its script is what is judged.
  return (
    (process.platform === 'win32' ? unwrapCodexPowerShell(params.command) : null) ?? params.command
  )
}

/** The host's answer to a read-only session's request; null when it isn't one to answer here. */
export function codexReadOnlyAnswer(
  request: Pick<CodexAppServerServerRequest, 'method' | 'params'>,
  mode: ReadOnlySessionMode = 'look-around'
): { result: unknown } | { error: string } | null {
  switch (request.method) {
    case CODEX_COMMAND_APPROVAL_METHOD: {
      const command = mode === 'look-around' ? requestedCommand(request.params) : null
      const allowed =
        command !== null &&
        lookAroundShellDecision(command, codexCommandShells()).decision === 'allow'
      return { result: { decision: allowed ? 'accept' : 'decline' } }
    }
    case CODEX_FILE_CHANGE_APPROVAL_METHOD:
      return { result: { decision: 'decline' } }
    case CODEX_MCP_ELICITATION_METHOD:
      return { result: { action: 'decline', content: null, _meta: null } }
    case CODEX_USER_INPUT_METHOD:
      return {
        error:
          mode === 'look-around'
            ? 'Nobody is watching a look-around run to answer.'
            : REPLY_ONLY_REFUSAL
      }
    default:
      return null
  }
}
