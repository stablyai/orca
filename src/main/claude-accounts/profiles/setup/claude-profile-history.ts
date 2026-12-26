import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  drainMergePending,
  MERGE_PENDING_SUFFIX,
  mergeDirectoryIntoLink
} from '../../../filesystem/merged-directory-link'
import { resolveClaudeDefaultHome } from '../claude-profile-paths'
import {
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import { mergeClaudeProfilePromptHistory } from './claude-profile-prompt-history'
import { ensureDirectory } from '../../../filesystem/ensure-directory'

// Exclude `sessions`: its live-process registry belongs to each folder's daemon.
export const CLAUDE_PROFILE_HISTORY_DIRS = [
  'projects',
  'session-env',
  'file-history',
  'shell-snapshots',
  'todos',
  'paste-cache',
  'tasks',
  'plans',
  'transcripts'
] as const

/** Link the default home's `name` folder in place of the profile's, moving its entries there. */
export async function mergeClaudeProfileDirectory(
  profile: string,
  home: string,
  name: string,
  platform: NodeJS.Platform,
  report: ClaudeProfileReport
): Promise<ClaudeProfileSurfaceOutcome> {
  const destination = join(home, name)
  const onWarning = (error: unknown) => warnClaudeProfile(report, name, error)
  const outcome = await mergeDirectoryIntoLink({
    source: join(profile, name),
    destination,
    platform,
    onWarning
  })
  if (outcome !== 'user-owned') {
    for (const folder of await versionedSetAsideFolders(profile, name)) {
      await drainMergePending(folder, destination, { onWarning }).catch(onWarning)
    }
  }
  return outcome
}

/** Repeated sharing sets a second conflicting version aside as `<name>.<time><suffix>`, oldest first. */
async function versionedSetAsideFolders(profile: string, name: string): Promise<string[]> {
  return (await readdir(profile, { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name.startsWith(`${name}.`) &&
        entry.name.endsWith(MERGE_PENDING_SUFFIX) &&
        /^\d+$/.test(entry.name.slice(name.length + 1, -MERGE_PENDING_SUFFIX.length))
    )
    .map((entry) => join(profile, entry.name))
    .sort()
}

/** Call after profile ownership checks and creation on the execution host. */
export async function shareClaudeProfileHistory(args: {
  profileHome: string
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; `~/.claude` when unset. */
  userConfigDir?: string
  platform?: NodeJS.Platform
}): Promise<ClaudeProfileReport> {
  const report = createClaudeProfileReport()
  const platform = args.platform ?? process.platform
  const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  await ensureDirectory(defaultHome, { mode: 0o700 })
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    await runClaudeProfileSurface(report, name, () =>
      mergeClaudeProfileDirectory(args.profileHome, defaultHome, name, platform, report)
    )
  }
  await runClaudeProfileSurface(report, 'history.jsonl', () =>
    mergeClaudeProfilePromptHistory(args.profileHome, defaultHome, platform, report)
  )
  return report
}
