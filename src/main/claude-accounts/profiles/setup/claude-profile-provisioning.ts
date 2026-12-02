import { randomUUID } from 'node:crypto'
import { constants, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import {
  resolveClaudeGlobalConfigFile,
  updateClaudeGlobalConfig
} from '../../../claude/configuration/claude-folder-trust-file'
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
import { syncClaudeProfileSettings } from './claude-profile-settings'
import {
  claudeProfileSettingsPaths,
  withClaudeProfileSettingsLock
} from './claude-profile-settings-writers'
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

/** Saved copies of settings or logins, like `settings.json.bak`, carry old provider keys. */
export function isClaudeSettingsBackup(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    lower.includes('.json') &&
    lower !== 'settings.json' &&
    lower !== 'settings.local.json' &&
    (lower.startsWith('settings') ||
      lower.includes('credential') ||
      /(^|[.\-_ ])(bak|backup|orig|old|corrupt|copy)([.\-_ \d]|$)/.test(lower))
  )
}

// What setups before backups were excluded copied in, so the only copies cleanup may remove.
function isSharedName(name: string): boolean {
  // Match Claude seeding exclusions for hidden state, daemon files, and per-folder memory.
  return (
    !UNSHARED_ENTRIES.has(name) &&
    !name.startsWith('.') &&
    !name.startsWith('daemon') &&
    !name.startsWith('agent-memory')
  )
}

export function isSharedEntry(name: string): boolean {
  return isSharedName(name) && !isClaudeSettingsBackup(name)
}

async function sameBytes(left: string, right: string): Promise<boolean> {
  return Promise.all([readFile(left), readFile(right)]).then(
    ([a, b]) => a.equals(b),
    () => false
  )
}

const SET_ASIDE = /^(.+)\.orca-removing-[0-9a-f-]{36}$/

/** Remove backups earlier setups copied in; only exact copies, so nothing Claude wrote is lost. */
async function removeCopiedBackups(
  defaultHome: string,
  profileHome: string,
  assertHeld: () => Promise<void>
): Promise<void> {
  for (const entry of await readdir(profileHome, { withFileTypes: true })) {
    const stranded = SET_ASIDE.exec(entry.name)?.[1]
    if (entry.isFile() && stranded) {
      // An earlier cleanup stopped before comparing; put the file back unless a newer one is there.
      const aside = join(profileHome, entry.name)
      await assertHeld()
      await copyFile(aside, join(profileHome, stranded), constants.COPYFILE_EXCL).then(
        () => rm(aside, { force: true }),
        () => {}
      )
      continue
    }
    if (!entry.isFile() || !isClaudeSettingsBackup(entry.name) || !isSharedName(entry.name)) {
      continue
    }
    const source = join(defaultHome, entry.name)
    const target = join(profileHome, entry.name)
    const [sourceInfo, targetInfo] = await Promise.all([
      stat(source).catch(() => null),
      stat(target).catch(() => null)
    ])
    // A backup the account changed stays where it is, without a rename and copy-back each refresh.
    if (
      !sourceInfo?.isFile() ||
      targetInfo?.size !== sourceInfo.size ||
      !(await sameBytes(target, source))
    ) {
      continue
    }
    // Compare the file actually set aside, so a save that lands meanwhile is never the one removed.
    const aside = `${target}.orca-removing-${randomUUID()}`
    await assertHeld()
    try {
      await rename(target, aside)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        continue
      }
      throw error
    }
    const copied = await sameBytes(aside, source)
    if (!copied) {
      // Put it back unless something saved a newer file there; then the set-aside copy stays.
      await copyFile(aside, target, constants.COPYFILE_EXCL)
    }
    await rm(aside, { force: true })
  }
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
        const outcome = linkClaudeProfileDirectory(source, target, platform)
        // Why: a pane's `claude` can run before setup and create e.g. plugins/installed_plugins.json.
        return outcome === 'user-owned' && args.firstSetup && lstatIfPresent(target)?.isDirectory()
          ? mergeClaudeProfileDirectory(args.profileHome, defaultHome, name, platform, report)
          : outcome
      }
      if (!entry?.isFile()) {
        return 'absent'
      }
      return name === 'CLAUDE.md' && imported
        ? copyClaudeProfileFile(source, target, () => Buffer.from(CLAUDE_PROFILE_MEMORY_IMPORT))
        : copyClaudeProfileFile(source, target)
    })
  }
  // Under the lock: Orca's JSON writer rotates settings.json.bak while it saves.
  await withClaudeProfileSettingsLock(args.profileHome, (assertHeld) =>
    removeCopiedBackups(defaultHome, args.profileHome, assertHeld)
  ).catch((error: unknown) => {
    warnClaudeProfile(report, 'profile', error)
  })
  await runClaudeProfileSurface(report, 'settings.json', () =>
    withClaudeProfileSettingsLock(args.profileHome, async (assertHeld) => {
      await assertHeld()
      return syncClaudeProfileSettings(...claudeProfileSettingsPaths(args.profileHome, defaultHome))
    })
  )
  const statePath = (configDir: string | undefined): string =>
    resolveClaudeGlobalConfigFile({
      env: { CLAUDE_CONFIG_DIR: configDir },
      homeDir: args.userHome,
      style: platform === 'win32' ? 'win32' : 'posix',
      exists: existsSync
    })
  await runClaudeProfileSurface(report, '.claude.json', () =>
    copyState(statePath(args.userConfigDir), statePath(args.profileHome))
  )
  return report
}
