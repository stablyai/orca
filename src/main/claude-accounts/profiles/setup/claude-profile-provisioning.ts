import {
  markerName,
  planOwnedBindingRemoval
} from '../../../claude/agent-view/agent-view-binding-plan'
import {
  parseClaudeAgentViewBindings,
  removeClaudeAgentViewBindings
} from '../../../claude/agent-view/agent-view-keybindings'
import { createHash } from 'node:crypto'
import { readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveClaudeGlobalConfigFileAsync } from '../../../claude/configuration/claude-folder-trust-file-async'
import { CLAUDE_PROFILE_HISTORY_DIRS, mergeClaudeProfileDirectory } from './claude-profile-history'
import {
  readClaudeProfileObject,
  resolveClaudeDefaultHome,
  type ClaudeProfileRead
} from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport
} from '../claude-profile-report'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import type { ClaudeProfileSettingsWrite } from './claude-profile-settings-digests'
import { copyClaudeProfileState } from './claude-profile-state-copy'
import {
  copyClaudeProfileFile,
  isFilledDirectory,
  linkClaudeProfileDirectory,
  linkClaudeProfileSkills,
  privateProfileFiles,
  PRIVATE_FILES,
  SETTINGS_FILES
} from './claude-profile-sharing'

export const CLAUDE_PROFILE_MEMORY_IMPORT = '@~/.claude/CLAUDE.md\n'

// Match runtime exclusions in Claude's self-hosted host-config snapshot.
const CLAUDE_RUNTIME_STATE_ENTRIES = [
  ...PRIVATE_FILES,
  'active-time.json',
  'antproto.json',
  'api-dumps',
  'backups',
  'bridge-spawn',
  'cache',
  'ccr',
  'ccr-home-seed.json',
  'chrome',
  'computer-use.lock',
  'daemon',
  'debug',
  'downloads',
  'dump-prompts',
  'feedback',
  'feedback-bundles',
  'file-history',
  'file-transfers',
  'gh-pr-status-cache.json',
  'history.jsonl',
  'ide',
  'image-cache',
  'jobs',
  'local',
  'local-settings',
  'logs',
  'loop.md',
  'mcp-discovery-cache',
  'mcp-needs-auth-cache.json',
  'mcp-skill-archives',
  'paste-cache',
  'plans',
  'policy-limits.json',
  'project-settings',
  'projects',
  'remote',
  'remote-control',
  'remote-settings.json',
  'scratch',
  'seed-admin',
  'server-sessions.json',
  'server.lock',
  'session-env',
  'sessions',
  'shares',
  'shell-snapshots',
  'startup-perf',
  'state',
  'stats-cache.json',
  'statsig',
  'storage-v2',
  'systemd',
  'tasks',
  'teams',
  'telemetry',
  'todos',
  'traces',
  'uploads',
  'usage-data'
] as const

// Settings and history have dedicated sharing paths; runtime state stays private.
const UNSHARED_ENTRIES: ReadonlySet<string> = new Set<string>([
  ...CLAUDE_RUNTIME_STATE_ENTRIES,
  ...SETTINGS_FILES,
  ...CLAUDE_PROFILE_HISTORY_DIRS
])

// Saved copies (`settings.json.bak.1`, `x.old`, `x.tmp`, `x~`, `settings copy.json`) can hold old
// keys. Only unambiguous backup forms: settings may read any other file from the account folder.
const DATA_EXT = '(json[5cl]?|ya?ml|toml|txt|ini|env|conf|cfg|xml|plist|db|sqlite3?)'
const SAVED_COPY_SUFFIX = /\.(bak|backup|orig|old)\d*([-_ ~][^.]*)?(\.[\d\-_:tz]+)*$|\.tmp$|~$/
// Claude's own interrupted atomic writes: `<file>.tmp.<8hex>` or `<file>.tmp.<pid>.<12hex>`.
const CLAUDE_WRITE_TEMP = /\.tmp\.(?:[0-9a-f]{8}|\d+\.[0-9a-f]{12})$/
const JSON_BACKUP = /\.json\.(bak|backup|orig|old)\d*(\.[^.]+)*$/
const BACKUP_TAG_BEFORE_EXT = new RegExp(`\\.(bak|backup|orig|old)\\d*\\.${DATA_EXT}$`)
const DATA_COPY = new RegExp(` (- )?copy( \\d+| \\(\\d+\\))?\\.${DATA_EXT}$`)

/** Lowercase names: on a case-insensitive disk `Settings.JSON` is the account's settings.json. */
function isUnsharedFile(lower: string): boolean {
  return (
    UNSHARED_ENTRIES.has(lower) ||
    SAVED_COPY_SUFFIX.test(lower) ||
    JSON_BACKUP.test(lower) ||
    DATA_COPY.test(lower) ||
    CLAUDE_WRITE_TEMP.test(lower) ||
    BACKUP_TAG_BEFORE_EXT.test(lower)
  )
}

function isSharedEntry(name: string): boolean {
  // Match Claude seeding exclusions for hidden state, daemon files, and per-folder memory.
  return (
    !UNSHARED_ENTRIES.has(name) &&
    !SETTINGS_FILES.includes(name.toLowerCase()) &&
    !name.startsWith('.') &&
    !name.startsWith('daemon') &&
    !name.startsWith('agent-memory')
  )
}

function personalKeybindings(
  source: Buffer,
  marker: ClaudeProfileRead<Record<string, unknown>>
): Buffer {
  if (marker.kind !== 'present') {
    return source
  }
  const raw = source.toString('utf8')
  const config = parseClaudeAgentViewBindings(raw)
  if (!config) {
    return source
  }
  const { removals } = planOwnedBindingRemoval(config, marker.value)
  return removals.length ? Buffer.from(removeClaudeAgentViewBindings(raw, removals)) : source
}

/** Call after ownership checks on the execution host; preserve account-bound state and credentials. */
export async function provisionClaudeProfile(args: {
  profileHome: string
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; `~/.claude` when unset. */
  userConfigDir?: string
  platform?: NodeJS.Platform
  /** Before the setup marker, a folder in the profile is one Claude made, not one the user owns. */
  firstSetup?: boolean
  skipManagedHooks?: boolean
  /** False for user-chosen folders so directory merges never recreate a disappeared root. */
  createDefaultHome?: boolean
  /** True when rollback already restored settings.json directly from its pre-switch snapshot. */
  skipSettingsSync?: boolean
  /** Reports what this attempt wrote to settings.json / settings-sync.json for safe rollback. */
  onSettingsWrite?: (write: ClaudeProfileSettingsWrite) => void
  /** Filled with SHA-256 digests of regular files Orca copied, so folder switches drop stale copies. */
  copiedFiles?: Record<string, string>
}): Promise<ClaudeProfileReport> {
  const platform = args.platform ?? process.platform
  const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  const report = createClaudeProfileReport()
  // Import ~/.claude memory to avoid duplicate parent-memory loading; copy custom homes.
  const imported = resolve(defaultHome) === resolve(args.userHome, '.claude')
  let names: string[] = []
  try {
    names = readdirSync(defaultHome)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      warnClaudeProfile(report, 'profile', error)
    }
  }
  const privatePaths = [join(args.userHome, '.claude.json')]
  const settingsPaths: string[] = []
  for (const name of names) {
    const lower = name.toLowerCase()
    if (SETTINGS_FILES.includes(lower)) {
      settingsPaths.push(join(defaultHome, name))
    } else if (!(args.skipManagedHooks && lower === 'keybindings.json') && isUnsharedFile(lower)) {
      privatePaths.push(join(defaultHome, name))
    }
  }
  const isPrivateFile = privateProfileFiles(defaultHome, privatePaths, settingsPaths)
  // Always visit skills: links in the account folder can outlive the personal folder.
  for (const name of new Set([...names.filter(isSharedEntry), 'skills'])) {
    const heldName = args.skipManagedHooks ? name.toLowerCase() : undefined
    if (heldName === markerName) {
      continue
    }
    const source = join(defaultHome, name)
    const target = join(args.profileHome, name)
    await runClaudeProfileSurface(report, name, async () => {
      // First setup merges the folder, and an empty one becomes a single link, like any directory.
      if (name === 'skills' && !args.firstSetup && (await isFilledDirectory(target))) {
        return linkClaudeProfileSkills({
          source,
          target,
          platform,
          onWarning: (error) => warnClaudeProfile(report, name, error)
        })
      }
      // Share linked entries according to their target type.
      const entry = statSync(source, { throwIfNoEntry: false })
      const personalOnly = heldName === 'keybindings.json'
      if (!personalOnly && entry?.isDirectory()) {
        const outcome = linkClaudeProfileDirectory(source, target, platform)
        // Why: a pane's `claude` can run before setup and create e.g. plugins/installed_plugins.json.
        return outcome === 'user-owned' && args.firstSetup && lstatIfPresent(target)?.isDirectory()
          ? mergeClaudeProfileDirectory(
              args.profileHome,
              defaultHome,
              name,
              platform,
              report,
              args.createDefaultHome ?? true
            )
          : outcome
      }
      // Directories, even linked ones, stay shared whatever their name.
      if (
        !entry?.isFile() ||
        (!personalOnly && isUnsharedFile(name.toLowerCase())) ||
        (await isPrivateFile(source, 'shared'))
      ) {
        return 'absent'
      }
      let render: ((raw: Buffer) => Buffer) | undefined
      if (personalOnly) {
        render = (raw) =>
          personalKeybindings(raw, readClaudeProfileObject(join(defaultHome, markerName)))
      } else if (name === 'CLAUDE.md' && imported) {
        render = () => Buffer.from(CLAUDE_PROFILE_MEMORY_IMPORT)
      }
      const recordCopy = args.copiedFiles
        ? (bytes: Buffer) => {
            args.copiedFiles![name] = createHash('sha256').update(bytes).digest('hex')
          }
        : undefined
      return copyClaudeProfileFile(source, target, render, recordCopy)
    })
  }
  for (const name of SETTINGS_FILES) {
    // Rollback restores settings.json from its snapshot; settings.local.json re-syncs from the old folder.
    if (args.skipSettingsSync && name === 'settings.json') {
      continue
    }
    await runClaudeProfileSurface(report, name, () => {
      const source = join(defaultHome, name)
      // Keep separate sync records beside the setup marker, outside the folder Claude reads.
      return syncClaudeProfileSettings(
        source,
        join(args.profileHome, name),
        join(dirname(args.profileHome), name.replace('.json', '-sync.json')),
        args.skipManagedHooks ? 'defer' : 'normal',
        isPrivateFile,
        name === 'settings.json' ? args.onSettingsWrite : undefined
      )
    })
  }
  const statePath = (configDir: string | undefined): Promise<string> =>
    resolveClaudeGlobalConfigFileAsync({
      env: { CLAUDE_CONFIG_DIR: configDir },
      homeDir: args.userHome,
      style: platform === 'win32' ? 'win32' : 'posix'
    })
  await runClaudeProfileSurface(report, '.claude.json', async () =>
    copyClaudeProfileState(
      await statePath(args.userConfigDir),
      await statePath(args.profileHome),
      // Beside the setup marker, outside the folder Claude reads.
      join(dirname(args.profileHome), 'state-sync.json'),
      join(dirname(args.profileHome), 'claude-state-sync.json')
    )
  )
  return report
}
