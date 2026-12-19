import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { writePiExtensionFile } from '../launch/pi-extension-file'

export const PI_RELOAD_EXTENSION_FILE = 'orca-reload.ts'
export const PI_RELOAD_STATUS_KEY = 'orca-reload'
export const PI_RELOAD_COMMAND_NAME = 'reload'
export const PI_RELOAD_COMMAND_DESCRIPTION =
  'Reload keybindings, extensions, skills, templates, themes, and context files'
export const PI_RELOAD_SUCCESS_TEXT = 'Reloaded extensions, skills, prompts, and settings.'

const MAX_RELOAD_ERROR_CHARS = 1024

export type PiReloadStatus = { kind: 'reloaded' } | { kind: 'error'; message: string }

/** Bridge Pi's built-in /reload into RPC mode, where get_commands and prompt only run extensions. */
export function getPiReloadExtensionSource(): string {
  return [
    `const STATUS_KEY = ${JSON.stringify(PI_RELOAD_STATUS_KEY)}`,
    `const COMMAND = ${JSON.stringify(PI_RELOAD_COMMAND_NAME)}`,
    `const DESCRIPTION = ${JSON.stringify(PI_RELOAD_COMMAND_DESCRIPTION)}`,
    '',
    'export default function (pi) {',
    '  let registered = false',
    '  const register = () => {',
    '    if (registered) return',
    // Yield if a user extension already registered /reload so Pi never renames both to reload:1 / reload:2.
    "    const existing = typeof pi.getCommands === 'function' && pi.getCommands().some((c) => c && c.name === COMMAND && c.source === 'extension')",
    '    if (existing) return',
    '    registered = true',
    '    pi.registerCommand(COMMAND, {',
    '      description: DESCRIPTION,',
    '      handler: async (_args, ctx) => {',
    // A rejected reload may already have invalidated ctx, so report through the ui bound before it ran.
    '        const ui = ctx.ui',
    "        if (typeof ctx.reload !== 'function') {",
    "          try { ui.setStatus(STATUS_KEY, 'error:Reload is not supported by this Pi version.') } catch {}",
    '          return',
    '        }',
    '        try {',
    '          await ctx.reload()',
    '        } catch (error) {',
    '          const message = error instanceof Error ? error.message : String(error)',
    "          try { ui.setStatus(STATUS_KEY, 'error:' + message) } catch {}",
    '        }',
    '      }',
    '    })',
    '  }',
    "  pi.on('session_start', (event, ctx) => {",
    '    register()',
    // Post-reload notification runs on the new instance because ctx.reload() invalidates the caller's ctx.
    "    if (event && event.reason === 'reload') {",
    "      try { ctx.ui.setStatus(STATUS_KEY, 'reloaded') } catch {}",
    '    }',
    '  })',
    '}',
    ''
  ].join('\n')
}

export function parsePiReloadStatus(raw: unknown): PiReloadStatus | null {
  if (typeof raw !== 'string') {
    return null
  }
  if (raw === 'reloaded') {
    return { kind: 'reloaded' }
  }
  if (raw.startsWith('error:')) {
    const message = raw.slice('error:'.length).trim().slice(0, MAX_RELOAD_ERROR_CHARS)
    return { kind: 'error', message: message || 'Pi reload failed.' }
  }
  return null
}

/** Include /reload in resting command probes that omit the live-session bridge extension. */
export function withPiReloadCommand(
  commands: AgentSessionSlashCommand[],
  bridgeAvailable = true
): AgentSessionSlashCommand[] {
  if (!bridgeAvailable || commands.some((command) => command.name === PI_RELOAD_COMMAND_NAME)) {
    return commands
  }
  return [
    ...commands,
    {
      name: PI_RELOAD_COMMAND_NAME,
      kind: 'command',
      description: PI_RELOAD_COMMAND_DESCRIPTION
    }
  ]
}

/** Write the Pi RPC reload extension once per content change; null never blocks launch. */
export async function ensurePiReloadExtension(
  directory: string,
  onFailed: (error: unknown) => void
): Promise<string | null> {
  try {
    return await writePiExtensionFile(
      directory,
      PI_RELOAD_EXTENSION_FILE,
      getPiReloadExtensionSource()
    )
  } catch (error) {
    onFailed(error)
    return null
  }
}

export async function piReloadLaunchField(input: {
  dataDirectory: string
  ensureReloadExtension?: () => Promise<string | null>
  logger?: StructuredAgentSessionLogger
}): Promise<{ reloadExtension?: string }> {
  const reloadExtension = await (
    input.ensureReloadExtension ??
    (() =>
      ensurePiReloadExtension(input.dataDirectory, (error) =>
        input.logger?.warn('Pi chat starts without its /reload bridge', {
          scope: 'pi-reload',
          error
        })
      ))
  )()
  return reloadExtension ? { reloadExtension } : {}
}
