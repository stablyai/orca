import { createHash, randomUUID } from 'node:crypto'
import { readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { dirname, join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { updateClaudeGlobalConfig } from '../../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGlobalConfigFileAsync } from '../../../claude/configuration/claude-folder-trust-file-async'
import { publishFileWithoutOverwrite } from '../../../filesystem/atomic-file-publication'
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
import {
  syncClaudeProfileSettings,
  type ClaudeProfileSettingsWrite
} from './claude-profile-settings'
import {
  mergeClaudeProfileState,
  recordClaudeProfileState,
  retireClaudeProfileState,
  unionClaudeProfileStateRecords,
  selectSharedClaudeProfileState,
  type ClaudeProfileStateRecord
} from './claude-profile-state'
import { copyClaudeProfileFile, linkClaudeProfileDirectory } from './claude-profile-sharing'

export const CLAUDE_PROFILE_MEMORY_IMPORT = '@~/.claude/CLAUDE.md\n'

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

async function readStateRecord(path: string): Promise<ClaudeProfileStateRecord | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    return typeof parsed === 'object' && parsed !== null && 'keys' in parsed
      ? (parsed as ClaudeProfileStateRecord)
      : null
  } catch {
    // Without a record nothing is retired; the next write starts one.
    return null
  }
}

async function copyState(
  source: string,
  target: string,
  recordPath: string
): Promise<ClaudeProfileSurfaceOutcome> {
  const existing = lstatIfPresent(target)
  if (existing?.isSymbolicLink()) {
    return 'user-owned'
  }
  const input = readClaudeProfileObject(source)
  if (input.kind === 'unavailable') {
    throw new ClaudeProfileSurfaceError('unreadable', 'Personal Claude state is unreadable')
  }
  const previous = await readStateRecord(recordPath)
  if (input.kind === 'absent' && (!previous || !existing)) {
    return 'absent'
  }
  const shared = input.kind === 'present' ? selectSharedClaudeProfileState(input.value) : {}
  const record = recordClaudeProfileState(shared)
  const writeRecord = async (value: ClaudeProfileStateRecord): Promise<void> => {
    const staged = `${recordPath}.${process.pid}.${randomUUID()}.tmp`
    try {
      await writeFile(staged, `${JSON.stringify(value)}\n`, { mode: 0o600 })
      await renameFileWithWindowsRetryAsync(staged, recordPath)
    } finally {
      await rm(staged, { force: true })
    }
  }
  // Recorded before the merge, so an interruption still lets a later switch retire either source.
  const pending = previous ? unionClaudeProfileStateRecords(previous, record) : record
  if (JSON.stringify(previous) !== JSON.stringify(pending)) {
    await writeRecord(pending)
  }
  const saveRecord = async (outcome: ClaudeProfileSurfaceOutcome) => {
    if (JSON.stringify(pending) !== JSON.stringify(record)) {
      await writeRecord(record)
    }
    return outcome
  }
  if (!existing) {
    const staged = `${target}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(staged, `${JSON.stringify(mergeClaudeProfileState({}, shared), null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600
      })
      // Publish atomically without replacing a file Claude created concurrently.
      if (publishFileWithoutOverwrite(staged, target)) {
        return saveRecord('synced')
      }
    } finally {
      rmSync(staged, { force: true })
    }
  }
  // Preserve keys Claude added only in this account folder; drop what only the old source gave.
  const outcome = await updateClaudeGlobalConfig(target, (current) => {
    const retired = previous ? retireClaudeProfileState(current, previous, shared) : current
    const config = mergeClaudeProfileState(retired, shared)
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
  return saveRecord(outcome === 'updated' ? 'merged' : 'unchanged')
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
      if (!entry?.isFile() || isUnsharedFile(name.toLowerCase())) {
        return 'absent'
      }
      const recordCopy = args.copiedFiles
        ? (bytes: Buffer) => {
            args.copiedFiles![name] = createHash('sha256').update(bytes).digest('hex')
          }
        : undefined
      return name === 'CLAUDE.md' && imported
        ? copyClaudeProfileFile(
            source,
            target,
            () => Buffer.from(CLAUDE_PROFILE_MEMORY_IMPORT),
            recordCopy
          )
        : copyClaudeProfileFile(source, target, undefined, recordCopy)
    })
  }
  if (!args.skipSettingsSync) {
    await runClaudeProfileSurface(report, 'settings.json', () =>
      syncClaudeProfileSettings(
        join(defaultHome, 'settings.json'),
        join(args.profileHome, 'settings.json'),
        // Beside the setup marker, outside the folder Claude reads.
        join(dirname(args.profileHome), 'settings-sync.json'),
        args.onSettingsWrite
      )
    )
  }
  const statePath = (configDir: string | undefined): Promise<string> =>
    resolveClaudeGlobalConfigFileAsync({
      env: { CLAUDE_CONFIG_DIR: configDir },
      homeDir: args.userHome,
      style: platform === 'win32' ? 'win32' : 'posix'
    })
  await runClaudeProfileSurface(report, '.claude.json', async () =>
    copyState(
      await statePath(args.userConfigDir),
      await statePath(args.profileHome),
      // Beside the setup marker, outside the folder Claude reads.
      join(dirname(args.profileHome), 'state-sync.json')
    )
  )
  return report
}
