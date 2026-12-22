import { join, resolve, win32 } from 'node:path'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { isWindowsWslUncPath } from './antigravity-process-cwd'

export const ANTIGRAVITY_SETTINGS_MAX_BYTES = 1024 * 1024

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

export type AntigravityCliUserSettings = {
  toolPermission?: string
  model?: string
  agentViewOnStart?: boolean
}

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
  const opened = await openLocalRegularFile(filePath).catch(() => null)
  if (!opened) {
    return null
  }
  try {
    const { handle, stats } = opened
    if (stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      return null
    }
    const buffer = await readLocalFileBounded(handle, ANTIGRAVITY_SETTINGS_MAX_BYTES, stats.size)
    return buffer.toString('utf8')
  } catch {
    return null
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
}

export async function readAntigravityCliSettings(
  homePath: string
): Promise<AntigravityCliUserSettings | null> {
  return readAntigravityAppSettings(join(homePath, '.gemini', 'antigravity-cli'))
}

export async function readAntigravityAppSettings(
  app: string
): Promise<AntigravityCliUserSettings | null> {
  const text = await readBoundedFile(join(app, 'settings.json'))
  if (text === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = parseJsonWithoutByteOrderMark(text)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null
  }
  const trimmed = (raw: unknown): string | undefined =>
    typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
  const toolPermission = trimmed('toolPermission' in parsed ? parsed.toolPermission : undefined)
  const model = trimmed('model' in parsed ? parsed.model : undefined)
  const agentViewOnStart =
    'agentViewOnStart' in parsed && typeof parsed.agentViewOnStart === 'boolean'
      ? parsed.agentViewOnStart
      : undefined
  return {
    ...(toolPermission ? { toolPermission } : {}),
    ...(model ? { model } : {}),
    ...(agentViewOnStart !== undefined ? { agentViewOnStart } : {})
  }
}

/** Mark launches on a local, non-Windows host whose agy reads this host's settings.json and opens Agent View on Start. */
export async function withAntigravityAgentViewOnStart<
  T extends { agent: string; isRemote: boolean }
>(inputs: T): Promise<T & { antigravityAgentViewOnStart?: true }> {
  if (
    inputs.agent !== 'antigravity' ||
    inputs.isRemote ||
    process.platform === 'win32' ||
    (await readAntigravityCliSettings(antigravityUserHome(process.env)))?.agentViewOnStart !== true
  ) {
    return inputs
  }
  return { ...inputs, antigravityAgentViewOnStart: true }
}

/** Whether the user's host `antigravity-cli/settings.json` sets `toolPermission: "always-proceed"`. */
export async function antigravityOwnPermissionGrantsFullAccess(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const settings = await readAntigravityCliSettings(antigravityUserHome(env, platform))
  return settings?.toolPermission === 'always-proceed'
}

/** The model the user's host agy starts on (`model` in its `settings.json`, a model name or id);
 *  `agy acp` leaves it unapplied (1.5.25). */
export async function readAntigravityConfiguredModel(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): Promise<string | undefined> {
  return (await readAntigravityCliSettings(antigravityUserHome(env, platform)))?.model
}

function resolveLaunchPathValue(
  value: string,
  homePath: string | undefined,
  platform: NodeJS.Platform,
  workspaceCwd: string | undefined
): string {
  const expanded = expandHomePath(value, homePath, platform)
  // agy.exe spawns in a local Windows cwd there, so relative and rooted (`/home/me/x`) values must
  // still resolve inside the WSL workspace's distro.
  if (workspaceCwd && isWindowsWslUncPath(workspaceCwd, platform)) {
    return win32.resolve(stripWin32LongPathPrefix(workspaceCwd), expanded)
  }
  return expanded
}

/** Extracts safe `agy acp`-compatible flags from saved Arguments while dropping TUI-only, Orca-owned, and unknown flags. */
export function resolveAntigravityUserLaunchArgs(
  tokens: readonly string[],
  homePath?: string,
  platform: NodeJS.Platform = process.platform,
  workspaceCwd?: string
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
        ? resolveLaunchPathValue(rawValue, homePath, platform, workspaceCwd)
        : rawValue
      forwarded.push(allowedValue.option, value)
      continue
    }
    // Anything else (TUI-only, Orca-owned, unknown, or a bare operand) is dropped: `agy acp` exits on undefined flags.
  }
  return forwarded
}
