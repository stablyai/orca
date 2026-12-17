import { join } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import type { AgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-types'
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
}): Promise<boolean> {
  const path = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: join(input.claudeConfigDir, 'projects'),
    cwd: input.cwd,
    strictErrors: input.strictErrors
  })
  return path !== null
}

/** A stored leaf implies resume; refuse known history in another account instead of starting fresh. */
export async function claudeLaunchResumesTranscript(input: {
  router: ClaudeProfileRouter | undefined
  leafUuid: string | null
  providerSessionId: string
  claudeConfigDir: string
  recordHome: string
  /** The home the chat last ran in, which may hold its transcript or rewind fork. */
  launchedHome?: string
  /** The launch cwd; Claude keeps its transcript in this folder's project bucket. */
  cwd?: string
  /** Ephemeral runs write no transcript, so a missing file starts fresh even with a saved leaf. */
  ephemeral?: boolean
  requireTranscript?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd, requireTranscript } = input
  if (
    !requireTranscript &&
    !input.ephemeral &&
    !router &&
    !input.followDesktopSelection &&
    input.leafUuid !== null
  ) {
    return true
  }
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  const existsIn = (home: string) =>
    hasTranscript({
      providerSessionId,
      claudeConfigDir: home,
      cwd,
      strictErrors: requireTranscript
    })
  if (await existsIn(claudeConfigDir)) {
    return true
  }
  if (!requireTranscript && input.leafUuid === null && !input.followDesktopSelection) {
    return false
  }
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection || requireTranscript
      ? chatHomes
      : []
  for (const home of new Set(otherHomes.filter((home) => home !== claudeConfigDir))) {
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
  return input.leafUuid !== null && !input.ephemeral
}

/** Until Claude writes the rewind's session, each launch forks it from the kept conversation. */
export function claudeRewindForkOptions(
  fork: AgentSessionRewindFork
): Pick<ClaudeStructuredSdkOptions, 'resume' | 'resumeSessionAt' | 'forkSession'> {
  return fork.throughEntryId
    ? { resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }
    : {}
}
