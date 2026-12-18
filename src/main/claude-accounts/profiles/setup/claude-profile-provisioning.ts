import { randomUUID } from 'node:crypto'
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { constants, copyFile, mkdir, readdir, stat, symlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { updateClaudeGlobalConfig } from '../../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../../../claude/configuration/claude-folder-trust-file-async'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
import {
  isLinkedDirectory,
  lstatIfPresent as lstatIfPresentAsync,
  MERGE_PENDING_SUFFIX,
  removeDirectoryLink
} from '../../../filesystem/merged-directory-link'
import { CLAUDE_PROFILE_HISTORY_DIRS, mergeClaudeProfileDirectory } from './claude-profile-history'
import { readClaudeProfileObject, resolveClaudeDefaultHome } from '../claude-profile-paths'
import { lstatIfPresent } from './claude-profile-prompt-history'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import { mergeClaudeProfileState, selectSharedClaudeProfileState } from './claude-profile-state'
import { copyClaudeProfileFile, linkClaudeProfileDirectory } from './claude-profile-sharing'

const CLAUDE_PROFILE_MEMORY_IMPORT = '@~/.claude/CLAUDE.md\n'

// Match runtime exclusions in Claude's self-hosted host-config snapshot.
const CLAUDE_RUNTIME_STATE_ENTRIES = [
  '.claude.json',
  '.claude.json.backup',
  '.credentials.json',
  '.session_ingress_token',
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
  'hfi-auth.json',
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
  'settings.json',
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
  if (lower === 'settings.local.json') {
    return false
  }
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
    !name.startsWith('.') &&
    !name.startsWith('daemon') &&
    !name.startsWith('agent-memory')
  )
}

async function copyState(source: string, target: string): Promise<ClaudeProfileSurfaceOutcome> {
  if (lstatIfPresent(target)?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude state is unreadable')
  }
  if (input.kind === 'absent') {
    return 'absent'
  }
  const shared = selectSharedClaudeProfileState(input.value)
  if (!lstatIfPresent(target)) {
    const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(staged, `${JSON.stringify(mergeClaudeProfileState({}, shared), null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600
      })
      // Publish atomically without replacing a file Claude created concurrently.
      if (publishFileWithoutOverwrite(staged, target)) {
        return 'synced'
      }
    } finally {
      rmSync(staged, { force: true })
    }
  }
  // Preserve keys Claude added only in this account folder.
  const outcome = await updateClaudeGlobalConfig(target, (current) => {
    const config = mergeClaudeProfileState(current, shared)
    return JSON.stringify(config) === JSON.stringify(current)
      ? { kind: 'unchanged' }
      : { kind: 'changed', config }
  })
  if (outcome === 'locked' || outcome === 'unreadable' || outcome === 'missing-config') {
    throw new ClaudeProfileSurfaceError(
      outcome === 'locked' ? 'locked' : 'unreadable',
      `Profile Claude state is ${outcome}`
    )
  }
  return outcome === 'updated' ? 'merged' : 'unchanged'
}

// Claude stores account-specific plugin data alongside shared installations.
async function sharePluginInstallations(
  source: string,
  target: string,
  platform: NodeJS.Platform,
  report: ClaudeProfileReport,
  firstSetup = false
): Promise<ClaudeProfileSurfaceOutcome> {
  // Detach only the old whole-directory link to the default home.
  if ((await lstatIfPresentAsync(target))?.isSymbolicLink()) {
    if (!(await isLinkedDirectory(target, source))) {
      return 'user-owned'
    }
    await removeDirectoryLink(target)
  }
  await mkdir(target, { recursive: true, mode: 0o700 })
  for (const name of await readdir(source)) {
    if (name.toLowerCase() === 'store') {
      continue
    }
    const from = join(source, name)
    const to = join(target, name)
    const surface = join('plugins', name)
    await runClaudeProfileSurface(report, surface, async () => {
      const entry = await stat(from)
      if (!entry.isFile() && !entry.isDirectory()) {
        return 'absent'
      }
      // A pane can start Claude and populate plugins before the first setup.
      const local = firstSetup ? await lstatIfPresentAsync(to) : undefined
      if (local?.isDirectory() && entry.isDirectory()) {
        return mergeClaudeProfileDirectory(target, source, name, platform, report)
      }
      if (local?.isFile()) {
        const saved = `${to}.${randomUUID()}${MERGE_PENDING_SUFFIX}`
        await renameFileWithWindowsRetryAsync(to, saved)
        warnClaudeProfile(
          report,
          surface,
          new ClaudeProfileSurfaceError('retained-conflict', `Kept local file at ${saved}`)
        )
      }
      try {
        if (entry.isDirectory()) {
          await symlink(from, to, platform === 'win32' ? 'junction' : 'dir')
        } else if (platform === 'win32') {
          // File symlinks can require elevation. Never replace a profile's own registry.
          await copyFile(from, to, constants.COPYFILE_EXCL)
          return 'synced'
        } else {
          await symlink(from, to)
        }
        return 'linked'
      } catch (error) {
        if (errnoCodeOrUnknown(error) === 'EEXIST') {
          return 'unchanged'
        }
        throw error
      }
    })
  }
  return 'synced'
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
}): Promise<ClaudeProfileReport> {
  const platform = args.platform ?? process.platform
  const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  const report = createClaudeProfileReport()
  // Import ~/.claude memory to avoid duplicate parent-memory loading; copy custom homes.
  const imported = resolve(defaultHome) === resolve(args.userHome, '.claude')
  let names: string[] = []
  try {
    names = readdirSync(defaultHome).filter(isSharedEntry)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      warnClaudeProfile(report, 'profile', error)
    }
  }
  for (const name of names) {
    const source = join(defaultHome, name)
    const target = join(args.profileHome, name)
    await runClaudeProfileSurface(report, name, () => {
      // Share linked entries according to their target type.
      const entry = statSync(source, { throwIfNoEntry: false })
      if (entry?.isDirectory()) {
        if (name.toLowerCase() === 'plugins') {
          return sharePluginInstallations(source, target, platform, report, args.firstSetup)
        }
        const outcome = linkClaudeProfileDirectory(source, target, platform)
        // A pane's Claude can create folders before setup.
        return outcome === 'user-owned' && args.firstSetup && lstatIfPresent(target)?.isDirectory()
          ? mergeClaudeProfileDirectory(args.profileHome, defaultHome, name, platform, report)
          : outcome
      }
      // Directories, even linked ones, stay shared whatever their name.
      if (!entry?.isFile() || isUnsharedFile(name.toLowerCase())) {
        return 'absent'
      }
      return name === 'CLAUDE.md' && imported
        ? copyClaudeProfileFile(source, target, () => Buffer.from(CLAUDE_PROFILE_MEMORY_IMPORT))
        : copyClaudeProfileFile(source, target)
    })
  }
  await runClaudeProfileSurface(report, 'settings.json', () =>
    syncClaudeProfileSettings(
      join(defaultHome, 'settings.json'),
      join(args.profileHome, 'settings.json'),
      // Beside the setup marker, outside the folder Claude reads.
      join(dirname(args.profileHome), 'settings-sync.json')
    )
  )
  const statePath = (configDir: string | undefined): Promise<string> =>
    resolveClaudeGlobalConfigFileAsync({
      env: { CLAUDE_CONFIG_DIR: configDir },
      homeDir: args.userHome,
      style: platform === 'win32' ? 'win32' : 'posix'
    })
  await runClaudeProfileSurface(report, '.claude.json', async () =>
    copyState(await statePath(args.userConfigDir), await statePath(args.profileHome))
  )
  return report
}
