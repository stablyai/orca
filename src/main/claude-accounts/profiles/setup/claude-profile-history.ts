import { join } from 'node:path'
import {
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

const HISTORY_ENTRY_RE = new RegExp(
  `^(?:(?:${CLAUDE_PROFILE_HISTORY_DIRS.join('|')})(?:(?:\\.\\d+)?\\${MERGE_PENDING_SUFFIX})?|history\\.jsonl(?:\\.orca-profile-.*)?)$`
)

export function claudeProfileHistoryKind(
  name: string,
  entry: { isSymbolicLink: () => boolean; isFile: () => boolean; nlink: number }
): 'private' | 'link' | null {
  if (!HISTORY_ENTRY_RE.test(name)) {
    return null
  }
  const link =
    entry.isSymbolicLink() ||
    name === 'history.jsonl.orca-profile-link' ||
    (name === 'history.jsonl' && entry.isFile() && entry.nlink > 1)
  return link ? 'link' : 'private'
}

/** Link the default home's `name` folder in place of the profile's, moving its entries there. */
export function mergeClaudeProfileDirectory(
  profile: string,
  home: string,
  name: string,
  platform: NodeJS.Platform,
  report: ClaudeProfileReport
): Promise<ClaudeProfileSurfaceOutcome> {
  return mergeDirectoryIntoLink({
    source: join(profile, name),
    destination: join(home, name),
    platform,
    onWarning: (error) => warnClaudeProfile(report, name, error)
  })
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
