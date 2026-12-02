import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_ACP_HOME } from '../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { antigravityOrcaHomeFolder } from './antigravity-agy-orca-home'
import { antigravityUserHome } from './antigravity-chat-user-skills'

export const ANTIGRAVITY_SETTINGS_MAX_BYTES = 1024 * 1024
const READ_CHUNK_BYTES = 64 * 1024

// TUI-only or Orca-owned flags that must never be forwarded from saved Arguments to `agy acp`.
const STRIPPED_VALUE_FLAGS = new Set(
  'app-data-dir app_data_dir cli-dir-name cli_dir_name conversation effort gemini-dir gemini_dir i ide-mcp-port ide_mcp_port input-format json-schema mode model output-format p print print-timeout project prompt prompt-interactive r resume settings'.split(
    ' '
  )
)
const STRIPPED_BOOLEAN_FLAGS = new Set(
  'c continue dangerously-skip-permissions dangerously_skip_permissions disable-slash-commands h help login new-project process-per-session process_per_session remote-agent remote-control stdio v version worker'.split(
    ' '
  )
)
const ACP_BOOLEAN_FLAGS = new Set(
  'disable-telemetry disable_telemetry include-default-customizations is_google3_workspace is_google_internal sandbox use_stubby_auth'.split(
    ' '
  )
)
const ACP_VALUE_FLAGS = new Set(
  'agent cli_log_file cloud_code_endpoint log-file override_user_agent_name'.split(' ')
)

export type AntigravityCliUserSettings = { toolPermission?: string }

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

async function readSettingsAtPath(filePath: string): Promise<AntigravityCliUserSettings | null> {
  const handle = await open(filePath, 'r').catch((error: unknown) => {
    if (!isMissingFileError(error)) {
      console.warn('[antigravity] could not open settings.json:', filePath, error)
    }
    return null
  })
  if (!handle) {
    return null
  }
  let text: string
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      console.warn('[antigravity] ignoring oversized or non-file settings.json:', filePath)
      return null
    }
    const chunks: Buffer[] = []
    let totalBytes = 0
    while (totalBytes <= ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      const buffer = Buffer.allocUnsafe(
        Math.min(READ_CHUNK_BYTES, ANTIGRAVITY_SETTINGS_MAX_BYTES + 1 - totalBytes)
      )
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) {
        break
      }
      totalBytes += bytesRead
      if (totalBytes > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
        console.warn('[antigravity] ignoring oversized settings.json:', filePath)
        return null
      }
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
    }
    text = Buffer.concat(chunks, totalBytes).toString('utf8')
  } catch (error) {
    if (!isMissingFileError(error)) {
      console.warn('[antigravity] could not read settings.json:', filePath, error)
    }
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    console.warn('[antigravity] ignoring malformed settings.json:', filePath, error)
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    console.warn('[antigravity] ignoring non-object settings.json:', filePath)
    return null
  }
  const raw = 'toolPermission' in parsed ? parsed.toolPermission : undefined
  return typeof raw === 'string' && raw.trim() ? { toolPermission: raw.trim() } : {}
}

export function readAntigravityCliSettings(
  homePath: string
): Promise<AntigravityCliUserSettings | null> {
  return readSettingsAtPath(join(homePath, '.gemini', 'antigravity-cli', 'settings.json'))
}

export async function antigravityOwnPermissionGrantsFullAccess(
  accountHome: AgentSessionAccountHome,
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const host = await readAntigravityCliSettings(antigravityUserHome(env, platform))
  if (host?.toolPermission !== undefined || !isLegacyAgentSessionAccountHome(accountHome)) {
    return host?.toolPermission === 'always-proceed'
  }
  const isolated = antigravityOrcaHomeFolder(accountHome)
    ? await readSettingsAtPath(join(accountHome.path, ANTIGRAVITY_ACP_HOME, 'settings.json'))
    : null
  return isolated?.toolPermission === 'always-proceed'
}

/** Extracts `agy acp`-compatible flags from saved Arguments while stripping TUI-only and Orca-owned flags. */
export function resolveAntigravityUserLaunchArgs(tokens: readonly string[]): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (!token || !token.startsWith('-') || token === '-') {
      continue
    }
    const separator = token.indexOf('=')
    const flag = (separator === -1 ? token : token.slice(0, separator)).replace(/^--?/, '')
    if (!flag || STRIPPED_BOOLEAN_FLAGS.has(flag)) {
      continue
    }
    if (ACP_BOOLEAN_FLAGS.has(flag)) {
      forwarded.push(token)
      continue
    }
    const next = tokens[index + 1]
    const strippedValue = STRIPPED_VALUE_FLAGS.has(flag)
    if (strippedValue || flag === 'add-dir' || flag === 'add_dir' || ACP_VALUE_FLAGS.has(flag)) {
      const value =
        separator === -1
          ? next && !next.startsWith('-')
            ? tokens[++index]
            : ''
          : token.slice(separator + 1)
      if (!value || !value.trim()) {
        const option =
          flag.length === 1 && !token.startsWith('--')
            ? `-${flag}`
            : `--${flag.replaceAll('_', '-')}`
        throw new StructuredAgentArgumentsError('Antigravity', option, 'missingValue')
      }
      if (!strippedValue) {
        if (flag === 'add-dir' || flag === 'add_dir') {
          forwarded.push('--add-dir', value)
        } else {
          forwarded.push(...(separator === -1 ? [token, value] : [token]))
        }
      }
      continue
    }
    forwarded.push(token)
    if (separator === -1 && next && !next.startsWith('-')) {
      forwarded.push(next)
      index += 1
    }
  }
  return forwarded
}
