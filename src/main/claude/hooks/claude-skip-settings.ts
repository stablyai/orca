import { readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import {
  CLAUDE_KEEP_PERMISSION_HOOK_ENV,
  CLAUDE_PERMISSION_GUARD_SKIP_ENV,
  CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV
} from '#shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import {
  claudeArgsBypass,
  skipsClaudePermissionGuard
} from '#shared/agent-launch/permissions/claude-permission-guard-skip'
import { claudeSettingsTurnSkipOff } from '#shared/agent-launch/permissions/claude-skip-off-settings'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { HooksConfig } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { parseHooksJsonText } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { resolveClaudeGitTrustRoot } from '../configuration/claude-git-trust-root'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { claudeHooksHeldBy, turnsSkipOffWithoutOrca } from './claude-permission-hook-rows'

/** What the settings of one Claude launch say about its skip variable. */
export type ClaudeSkipSettings = {
  /** Which of Orca's hooks the launch's config folder holds. */
  held: ReturnType<typeof claudeHooksHeldBy>
  /** That folder's settings make Claude ignore the variable, whoever sets it. */
  skipIsOff: boolean
  /** The project's settings do. */
  projectSkipIsOff: boolean
  /** The config folder's settings start Claude in bypass mode. */
  settingsBypass: boolean
}

function readSettings(path: string): Promise<HooksConfig | null> {
  return readFile(path, 'utf8').then(parseHooksJsonText, () => null)
}

/** Claude takes both files from its start folder, never from one above it. In a git repository the local one
 *  also comes from the main checkout, though not on Windows or from a home folder that is itself a repository. */
async function projectSettingsFiles(cwd: string): Promise<string[]> {
  const local = join('.claude', 'settings.local.json')
  const files = [join(cwd, '.claude', 'settings.json'), join(cwd, local)]
  const root = process.platform === 'win32' ? null : await resolveClaudeGitTrustRoot(cwd)
  const home = await realpath(homedir()).catch(homedir)
  return root === null || root === home ? files : [...files, join(root, local)]
}

export async function readClaudeSkipSettings(
  env: NodeJS.ProcessEnv,
  cwd: string | undefined
): Promise<ClaudeSkipSettings> {
  const [settings, ...project] = await Promise.all(
    [
      join(defaultClaudeConfigDir(env), 'settings.json'),
      ...(cwd ? await projectSettingsFiles(cwd) : [])
    ].map(readSettings)
  )
  const permissions = settings?.permissions
  const held = settings ? claudeHooksHeldBy(settings) : 'none'
  return {
    held,
    skipIsOff: held === 'all' || (settings !== null && turnsSkipOffWithoutOrca(settings)),
    projectSkipIsOff: project.some((file) => file !== null && claudeSettingsTurnSkipOff(file)),
    settingsBypass: isPlainRecord(permissions) && permissions.defaultMode === 'bypassPermissions'
  }
}

/** The rule of a pane's `claude` function, for the Claude that `orca claude-teams` starts without it. */
export async function withClaudePermissionHookPlugin(
  env: Record<string, string>,
  args: readonly string[],
  cwd: string
): Promise<Record<string, string>> {
  const pluginDir = env[CLAUDE_PERMISSION_HOOK_PLUGIN_DIR_ENV]
  if (!pluginDir || (await readSettings(join(pluginDir, 'hooks', 'hooks.json'))) === null) {
    return env
  }
  const next = { ...env }
  if (env[CLAUDE_KEEP_PERMISSION_HOOK_ENV]) {
    delete next[CLAUDE_PERMISSION_GUARD_SKIP_ENV]
  }
  const settings = await readClaudeSkipSettings(next, cwd)
  // Orca's hooks were never put in this config folder.
  if (settings.held === 'none') {
    return next
  }
  const bypass = claudeArgsBypass(args)
  const skips =
    skipsClaudePermissionGuard(next) &&
    !settings.skipIsOff &&
    !settings.projectSkipIsOff &&
    (bypass === 'yes' || (bypass === 'config' && settings.settingsBypass))
  const dirs = (env.CLAUDE_CODE_PLUGIN_DIRS ?? '')
    .split(delimiter)
    .filter((dir) => dir !== '' && dir !== pluginDir)
  next.CLAUDE_CODE_PLUGIN_DIRS = [...dirs, ...(skips ? [] : [pluginDir])].join(delimiter)
  return next
}
