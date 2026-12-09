import { join } from 'node:path'
import type { AgentSessionRewindFork } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import type { ClaudeStructuredSdkOptions } from './claude-structured-launch-types'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { prepareClaudeLaunchAccount } from './claude-launch-account'

/** Follow the current account selection and pin its environment for this launch. */
export async function resolveClaudeStructuredLaunchHome(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string
): Promise<string> {
  return (await prepareClaudeLaunchAccount(router, env, recordHome)).home
}

async function claudeTranscriptExists(input: {
  providerSessionId: string
  claudeConfigDir: string
  cwd?: string
}): Promise<boolean> {
  const path = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: join(input.claudeConfigDir, 'projects'),
    cwd: input.cwd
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
  /** The launch cwd; Claude keeps its transcript in this folder's project bucket. */
  cwd?: string
  /** Ephemeral runs write no transcript, so a missing file starts fresh even with a saved leaf. */
  ephemeral?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
  /** Provider-isolated config dirs never resume without a transcript inside that target dir. */
  requireTranscriptInTargetHome?: boolean
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd, requireTranscriptInTargetHome } = input
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  if (requireTranscriptInTargetHome) {
    return hasTranscript({ providerSessionId, claudeConfigDir, cwd })
  }
  if (!input.ephemeral && !router && !input.followDesktopSelection && input.leafUuid !== null) {
    return true
  }
  if (await hasTranscript({ providerSessionId, claudeConfigDir, cwd })) {
    return true
  }
  if (input.leafUuid === null && !input.followDesktopSelection) {
    return false
  }
  const otherHomes = router
    ? [input.recordHome, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection
      ? [input.recordHome]
      : []
  for (const home of otherHomes.filter((home) => home !== claudeConfigDir)) {
    if (await hasTranscript({ providerSessionId, claudeConfigDir: home, cwd })) {
      throw new AgentSessionPreSpawnError(
        new Error('claude transcript is not in the selected account'),
        { reason: 'historyInOtherAccount' }
      )
    }
  }
  // Ephemeral runs write no transcript, so a saved leaf starts fresh when no home holds one.
  return input.leafUuid !== null && !input.ephemeral
}

/** Until Claude writes the rewind's session, each launch forks it from the kept conversation when present. */
export async function claudeRewindForkLaunchOptions(input: {
  fork: AgentSessionRewindFork | null
  resumesTranscript: boolean
  router: ClaudeProfileRouter | undefined
  claudeConfigDir: string
  recordHome: string
  cwd?: string
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
  requireTranscriptInTargetHome?: boolean
}): Promise<Pick<ClaudeStructuredSdkOptions, 'resume' | 'resumeSessionAt' | 'forkSession'>> {
  const { fork, resumesTranscript } = input
  if (!fork || resumesTranscript || !fork.throughEntryId) {
    return {}
  }
  const hasSource = await claudeLaunchResumesTranscript({
    router: input.router,
    leafUuid: fork.throughEntryId,
    providerSessionId: fork.sourceSessionId,
    claudeConfigDir: input.claudeConfigDir,
    recordHome: input.recordHome,
    cwd: input.cwd,
    followDesktopSelection: input.followDesktopSelection,
    hasTranscript: input.hasTranscript,
    ...(input.requireTranscriptInTargetHome ? { requireTranscriptInTargetHome: true } : {})
  })
  return hasSource
    ? { resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }
    : {}
}
