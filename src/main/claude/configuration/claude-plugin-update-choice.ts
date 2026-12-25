import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../shared/shell/launch/environment-overlay'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { disablesUpdates } from '../../agent-cli-update/agent-cli-auto-update-admission'
import { captureLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { resolveClaudeGlobalConfigFileAsync } from './claude-folder-trust-file-async'
import { resolveClaudeGitTrustRoot } from './claude-git-trust-root'
import { claudeManagedSettingsDir, claudeManagedSettingsFile } from './claude-managed-settings-file'
import {
  claudeMacOsPolicyPlists,
  MAX_CLAUDE_POLICY_BYTES,
  readClaudeMacOsPolicyPlist,
  readClaudeWindowsPolicyValues
} from './claude-os-policy-settings'

const LOOKUP_DEADLINE_MS = 1_500

const settingsSchema = lazyZodSchema(() => {
  const settings = z.object({
    env: z.record(z.string(), z.unknown()).optional(),
    // Claude runs these programs to compute more settings, so their answer is unknown here.
    policyHelper: z.undefined().optional(),
    policyHelpers: z.undefined().optional()
  })
  // Server-managed settings nest under `settings`, macOS profiles under `Settings`.
  return settings.extend({ settings: settings.optional(), Settings: settings.optional() })
})

/** Whether `env` itself decides Claude's plugin updates; names match without case, as on Windows. */
export function choosesClaudePluginUpdates(
  env: Readonly<Record<string, unknown>>,
  includesStartupDefaults = false
): boolean {
  const named = Object.fromEntries(
    Object.entries(env).map(([name, value]) => [name.toUpperCase(), String(value ?? '')])
  )
  return Boolean(
    named.FORCE_AUTOUPDATE_PLUGINS ||
    // Claude treats any value here as on, even `0`.
    named.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC ||
    disablesUpdates(named, includesStartupDefaults)
  )
}

function settingsChoosePluginUpdates(json: string): boolean {
  const parsed = settingsSchema.parse(parseJsonWithoutByteOrderMark(json))
  return [parsed, parsed.settings, parsed.Settings].some((part) =>
    choosesClaudePluginUpdates(part?.env ?? {})
  )
}

async function absentAsNull<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function readSettingsText(file: string): Promise<string | null> {
  if (
    process.platform === 'win32' &&
    (parseWslUncPath(file) || (await blockedWslDistroForPath(file)))
  ) {
    throw new Error(`Claude settings are inside WSL: ${file}`)
  }
  const info = await absentAsNull(stat(file))
  if (info && (!info.isFile() || info.size > MAX_CLAUDE_POLICY_BYTES)) {
    throw new Error(`Unreadable Claude settings: ${file}`)
  }
  return info && absentAsNull(readFile(file, 'utf8'))
}

async function settingsFileChooses(file: string): Promise<boolean> {
  const text = await readSettingsText(file)
  return text !== null && settingsChoosePluginUpdates(text)
}

async function managedFilesChoose(env: NodeJS.ProcessEnv): Promise<boolean> {
  const dropInDir = join(claudeManagedSettingsDir(env), 'managed-settings.d')
  const dropIns = (await absentAsNull(readdir(dropInDir))) ?? []
  const files = dropIns
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(dropInDir, name))
  const chosen = await Promise.all(
    [claudeManagedSettingsFile(env), ...files].map(settingsFileChooses)
  )
  return chosen.includes(true)
}

async function osPolicyChooses(): Promise<boolean> {
  if (process.platform === 'darwin') {
    const profiles = await Promise.all(claudeMacOsPolicyPlists().map(readClaudeMacOsPolicyPlist))
    return profiles.some((json) => json !== null && settingsChoosePluginUpdates(json))
  }
  if (process.platform !== 'win32') {
    return false
  }
  const registry = loadWindowsNativeRegistry()
  return [registry.HK.LM, registry.HK.CU]
    .flatMap((root) => readClaudeWindowsPolicyValues(registry, root))
    .some((value) => settingsChoosePluginUpdates(z.string().parse(value)))
}

async function globalConfigChooses(env: NodeJS.ProcessEnv, cwd: string): Promise<boolean> {
  const windows = process.platform === 'win32'
  const file = await resolveClaudeGlobalConfigFileAsync({
    env,
    homeDir:
      readEnvironmentVariable(env, windows ? 'USERPROFILE' : 'HOME', process.platform) || homedir(),
    style: windows ? 'win32' : 'posix',
    cwd
  })
  // This file holds every project's history, so scan it rather than parse it on a terminal start.
  const text = (await readSettingsText(file)) ?? ''
  return (
    /"autoUpdates"\s*:\s*false/.test(text) &&
    // The native installer writes this pair itself; it leaves updates on.
    !/"autoUpdatesProtectedForNative"\s*:\s*true/.test(text)
  )
}

async function hostChooses(
  launchEnv: Readonly<Record<string, string>>,
  cwd: string
): Promise<boolean> {
  const login = await captureLoginShellEnvironment({ cachedOnly: true })
  if (
    login.status !== 'captured' ||
    choosesClaudePluginUpdates(login.env) ||
    choosesClaudePluginUpdates(process.env)
  ) {
    return true
  }
  const env = overlayEnvironmentVariables<string | undefined>(
    { ...process.env, ...login.env },
    launchEnv,
    process.platform
  )
  const configDir = defaultClaudeConfigDir(env)
  // A worktree's local settings live at the main checkout's root.
  const projectDirs = [cwd, (await resolveClaudeGitTrustRoot(cwd)) ?? cwd]
  const settingsFiles = new Set([
    ...['settings.json', 'settings.local.json', 'remote-settings.json'].map((name) =>
      join(configDir, name)
    ),
    ...projectDirs.flatMap((dir) =>
      ['settings.json', 'settings.local.json'].map((name) => join(dir, '.claude', name))
    )
  ])
  const chosen = await Promise.all([
    ...[...settingsFiles].map(settingsFileChooses),
    managedFilesChoose(env),
    osPolicyChooses(),
    globalConfigChooses(env, cwd)
  ])
  return chosen.includes(true)
}

/** Whether this host already decides Claude's plugin updates. Anything unreadable or slow counts as yes. */
export function hostChoosesClaudePluginUpdates(
  launchEnv: Readonly<Record<string, string>>,
  cwd: string
): Promise<boolean> {
  return withTimeout(hostChooses(launchEnv, cwd), LOOKUP_DEADLINE_MS, true)
}
