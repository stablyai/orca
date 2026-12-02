import { open, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'
import { antigravityUserHome } from './antigravity-chat-user-skills'

export const ANTIGRAVITY_SETTINGS_MAX_BYTES = 1024 * 1024
const READ_CHUNK_BYTES = 64 * 1024

// TUI-only or Orca-owned value flags whose operand should be skipped if present.
const STRIPPED_VALUE_FLAGS = new Set([
  'app-data-dir',
  'app_data_dir',
  'cli-dir-name',
  'cli_dir_name',
  'cli_log_file',
  'cloud_code_endpoint',
  'conversation',
  'effort',
  'gemini-dir',
  'gemini_dir',
  'i',
  'ide-mcp-port',
  'ide_mcp_port',
  'input-format',
  'json-schema',
  'mode',
  'model',
  'output-format',
  'override_user_agent_name',
  'p',
  'print',
  'print-timeout',
  'project',
  'prompt',
  'prompt-interactive',
  'r',
  'resume',
  'settings'
])

const ALLOWED_VALUE_FLAGS = new Map<string, { option: string; expandHome?: true }>([
  ['add-dir', { option: '--add-dir', expandHome: true }],
  ['agent', { option: '--agent' }],
  ['log-file', { option: '--log-file', expandHome: true }]
])

const ALLOWED_BOOLEAN_FLAGS = new Map<string, string>([
  ['sandbox', '--sandbox'],
  ['disable-telemetry', '--disable-telemetry'],
  ['disable_telemetry', '--disable-telemetry']
])

export type AntigravityCliUserSettings = { toolPermission?: string }

function expandHomePath(
  value: string,
  homePath: string | undefined,
  platform: NodeJS.Platform
): string {
  if (!homePath) {
    return value
  }
  if (value === '~') {
    return homePath
  }
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) {
    return resolve(homePath, value.slice(2))
  }
  return value
}

async function readBoundedFile(filePath: string): Promise<string | null> {
  // Pre-stat follows symlinks and rejects FIFOs/directories/oversized files before open().
  const pre = await stat(filePath).catch(() => null)
  if (!pre?.isFile() || pre.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
    return null
  }
  const handle = await open(filePath, 'r').catch(() => null)
  if (!handle) {
    return null
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile() || stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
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
        return null
      }
      chunks.push(bytesRead === buffer.length ? buffer : buffer.subarray(0, bytesRead))
    }
    return Buffer.concat(chunks, totalBytes).toString('utf8')
  } catch {
    return null
  } finally {
    await handle.close().catch(() => undefined)
  }
}

export async function readAntigravityCliSettings(
  homePath: string
): Promise<AntigravityCliUserSettings | null> {
  const text = await readBoundedFile(join(homePath, '.gemini', 'antigravity-cli', 'settings.json'))
  if (text === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const raw = 'toolPermission' in parsed ? parsed.toolPermission : undefined
  return typeof raw === 'string' && raw.trim() ? { toolPermission: raw.trim() } : {}
}

/** Whether the user's host `antigravity-cli/settings.json` sets `toolPermission: "always-proceed"`. */
export async function antigravityOwnPermissionGrantsFullAccess(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const settings = await readAntigravityCliSettings(antigravityUserHome(env, platform))
  return settings?.toolPermission === 'always-proceed'
}

/** Extracts safe `agy acp`-compatible flags from saved Arguments while dropping TUI-only, Orca-owned, and unknown flags. */
export function resolveAntigravityUserLaunchArgs(
  tokens: readonly string[],
  homePath?: string,
  platform: NodeJS.Platform = process.platform
): string[] {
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
    if (!flag) {
      continue
    }
    const allowedBoolean = ALLOWED_BOOLEAN_FLAGS.get(flag)
    if (allowedBoolean) {
      if (separator === -1) {
        forwarded.push(allowedBoolean)
      } else {
        const value = token
          .slice(separator + 1)
          .trim()
          .toLowerCase()
        if (!value) {
          throw new StructuredAgentArgumentsError('Antigravity', allowedBoolean, 'missingValue')
        }
        if (value !== 'true' && value !== 'false') {
          throw new StructuredAgentArgumentsError(
            'Antigravity',
            allowedBoolean,
            'unsupportedOption'
          )
        }
        forwarded.push(`${allowedBoolean}=${value}`)
      }
      continue
    }
    const allowedValue = ALLOWED_VALUE_FLAGS.get(flag)
    if (allowedValue) {
      const next = tokens[index + 1]
      const rawValue =
        separator === -1
          ? next && !next.startsWith('-')
            ? tokens[++index]
            : ''
          : token.slice(separator + 1)
      if (!rawValue || !rawValue.trim()) {
        throw new StructuredAgentArgumentsError('Antigravity', allowedValue.option, 'missingValue')
      }
      const value = allowedValue.expandHome
        ? expandHomePath(rawValue, homePath, platform)
        : rawValue
      forwarded.push(allowedValue.option, value)
      continue
    }
    if (STRIPPED_VALUE_FLAGS.has(flag) && separator === -1) {
      const next = tokens[index + 1]
      if (next && !next.startsWith('-')) {
        index += 1
      }
    }
  }
  return forwarded
}
