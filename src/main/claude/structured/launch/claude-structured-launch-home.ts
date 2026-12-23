import { realpath } from 'node:fs/promises'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import type { AgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-types'
import { joinClaudeProjectsPath } from '../../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { prepareClaudeLaunchAccount } from './claude-launch-account'

/** Follow the current account selection and pin its environment for this launch. */
export async function resolveClaudeStructuredLaunchHome(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string
): Promise<string> {
  return (await prepareClaudeLaunchAccount(router, env, recordHome)).home
}

/** Where the chat last ran; launches follow the selection, so it can differ from the record's home. */
export function claudeLastLaunchedHome(record: AgentSessionRecord): string | undefined {
  const launched = record.launchedAccount?.accountHome
  return launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined
}

async function claudeTranscriptExists(input: {
  providerSessionId: string
  claudeConfigDir: string
  cwd?: string
  strictErrors?: boolean
  cwdBucketOnly?: boolean
}): Promise<boolean> {
  const path = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: joinClaudeProjectsPath(input.claudeConfigDir, 'projects'),
    cwd: input.cwd,
    cwdBucketOnly: input.cwdBucketOnly,
    strictErrors: input.strictErrors
  })
  return path !== null
}

/** A stored leaf implies resume; refuse known history in another account instead of starting fresh. */
export async function claudeLaunchResumesTranscript(input: {
  router: ClaudeProfileRouter | undefined
  leafUuid: string | null
  /** The chat took over a saved conversation, which has no leaf until its first turn here. */
  adopted?: boolean
  providerSessionId: string
  claudeConfigDir: string
  recordHome: string
  /** The home the chat last ran in, which may hold its transcript or rewind fork. */
  launchedHome?: string
  /** The launch cwd; Claude keeps its transcript in this folder's project bucket. */
  cwd?: string
  /** Claude's --session-id collision check reads only the cwd's bucket, so skip the every-bucket scan. */
  cwdBucketOnly?: boolean
  /** Ephemeral runs write no transcript, so a missing file starts fresh even with a saved leaf. */
  ephemeral?: boolean
  requireTranscript?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd, cwdBucketOnly, requireTranscript } =
    input
  const hasHistory = input.leafUuid !== null || input.adopted === true
  if (
    !requireTranscript &&
    !input.ephemeral &&
    !router &&
    !input.followDesktopSelection &&
    hasHistory
  ) {
    return true
  }
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  const existsIn = (home: string) =>
    hasTranscript({
      providerSessionId,
      claudeConfigDir: home,
      cwd,
      cwdBucketOnly,
      strictErrors: requireTranscript
    })
  if (await existsIn(claudeConfigDir)) {
    return true
  }
  if (!requireTranscript && !hasHistory && !input.followDesktopSelection) {
    return false
  }
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection || requireTranscript
      ? chatHomes
      : []
  // Linked accounts share one projects folder; an unresolved one (null) is always searched.
  const resolveProjects = async (home: string): Promise<string | null> =>
    isWslUncPath(home) ? null : realpath(joinClaudeProjectsPath(home, 'projects')).catch(() => null)
  const searched = new Set([await resolveProjects(claudeConfigDir)])
  for (const home of new Set(otherHomes.filter((home) => home !== claudeConfigDir))) {
    const projects = await resolveProjects(home)
    if (projects !== null && searched.has(projects)) {
      continue
    }
    searched.add(projects)
    if (await existsIn(home)) {
      throw new AgentSessionPreSpawnError(
        new Error('claude transcript is not in the selected account'),
        { reason: 'historyInOtherAccount' }
      )
    }
  }
  if (requireTranscript) {
    throw new AgentSessionPreSpawnError(new Error('Claude transcript is missing'), {
      reason: 'savedConversationMissing'
    })
  }
  // Ephemeral runs write no transcript, so a saved leaf starts fresh when no home holds one.
  return hasHistory && !input.ephemeral
}

/** Until Claude writes the rewind's session, each launch forks it from the kept conversation. */
export function claudeRewindForkOptions(
  fork: AgentSessionRewindFork
): Pick<ClaudeStructuredSdkOptions, 'resume' | 'resumeSessionAt' | 'forkSession'> {
  return fork.throughEntryId
    ? { resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }
    : {}
}
