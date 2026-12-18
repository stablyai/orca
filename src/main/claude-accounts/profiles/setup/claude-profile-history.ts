import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import '../../../filesystem/atomic-file-publication'
import {
  MERGE_PENDING_SUFFIX,
  mergeDirectoryIntoLink
} from '../../../filesystem/merged-directory-link'
import { resolveClaudeDefaultHome } from '../claude-profile-paths'
import { checkClaudeConfigFolder, claudeConfigFolderProblemMessage } from '../claude-config-folder'
import {
  ClaudeProfileSurfaceError,
  createClaudeProfileReport,
  runClaudeProfileSurface,
  warnClaudeProfile,
  type ClaudeProfileReport,
  type ClaudeProfileSurfaceOutcome
} from '../claude-profile-report'
import {
  isolateClaudeProfilePromptHistoryPending,
  mergeClaudeProfilePromptHistory,
  renameUnlessAbsent
} from './claude-profile-prompt-history'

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
export function mergeClaudeProfileDirectory(
  profile: string,
  home: string,
  name: string,
  platform: NodeJS.Platform,
  report: ClaudeProfileReport,
  createDestinationParents = true
): Promise<ClaudeProfileSurfaceOutcome> {
  return mergeDirectoryIntoLink({
    source: join(profile, name),
    destination: join(home, name),
    platform,
    createDestinationParents,
    onWarning: (error) => warnClaudeProfile(report, name, error)
  })
}

/** Set merges left unfinished for another folder aside under names no drain reads, so none moves here. */
export async function isolateClaudeProfileHistoryStaging(profileHome: string): Promise<void> {
  const stamp = Date.now()
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    await renameUnlessAbsent(
      join(profileHome, `${name}${MERGE_PENDING_SUFFIX}`),
      join(profileHome, `${name}.${stamp}${MERGE_PENDING_SUFFIX}`)
    )
  }
  await isolateClaudeProfilePromptHistoryPending(profileHome, stamp)
}

/** Call after profile ownership checks and creation on the execution host. */
export async function shareClaudeProfileHistory(args: {
  profileHome: string
  userHome: string
  /** The user's own CLAUDE_CONFIG_DIR; `~/.claude` when unset. */
  userConfigDir?: string
  /** False for user-chosen folders so a disappeared folder is never recreated empty. */
  createDefaultHome?: boolean
  platform?: NodeJS.Platform
}): Promise<ClaudeProfileReport> {
  const report = createClaudeProfileReport()
  const platform = args.platform ?? process.platform
  const defaultHome = resolveClaudeDefaultHome(args.userHome, args.userConfigDir)
  const createDefaultHome = args.createDefaultHome ?? true
  if (createDefaultHome) {
    mkdirSync(defaultHome, { recursive: true, mode: 0o700 })
  } else {
    const problem = await checkClaudeConfigFolder(defaultHome)
    if (problem) {
      throw new ClaudeProfileSurfaceError(
        'unreadable',
        claudeConfigFolderProblemMessage(defaultHome, problem)
      )
    }
  }
  for (const name of CLAUDE_PROFILE_HISTORY_DIRS) {
    await runClaudeProfileSurface(report, name, () =>
      mergeClaudeProfileDirectory(
        args.profileHome,
        defaultHome,
        name,
        platform,
        report,
        createDefaultHome
      )
    )
  }
  await runClaudeProfileSurface(report, 'history.jsonl', () =>
    mergeClaudeProfilePromptHistory(args.profileHome, defaultHome, platform, report)
  )
  return report
}
