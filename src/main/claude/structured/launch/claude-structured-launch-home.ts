import { join } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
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

/** Where the chat last ran; launches follow the selection, so it can differ from the record's home. */
export function claudeLastLaunchedHome(
  record: Pick<AgentSessionRecord, 'launchedAccount'>
): string | undefined {
  const launched = record.launchedAccount?.accountHome
  return launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined
}

export async function claudeTranscriptExists(input: {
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
  /** The home the chat last ran in, which may hold its transcript or rewind fork. */
  launchedHome?: string
  /** The launch cwd; Claude keeps its transcript in this folder's project bucket. */
  cwd?: string
  /** Ephemeral runs write no transcript, so a missing file starts fresh even with a saved leaf. */
  ephemeral?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd } = input
  if (!input.ephemeral && !router && !input.followDesktopSelection && input.leafUuid !== null) {
    return true
  }
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  if (await hasTranscript({ providerSessionId, claudeConfigDir, cwd })) {
    return true
  }
  if (input.leafUuid === null && !input.followDesktopSelection) {
    return false
  }
  if (await claudeTranscriptHomeElsewhere({ ...input, hasTranscript })) {
    throw new AgentSessionPreSpawnError(
      new Error('claude transcript is not in the selected account'),
      { reason: 'historyInOtherAccount' }
    )
  }
  // Ephemeral runs write no transcript, so a saved leaf starts fresh when no home holds one.
  return input.leafUuid !== null && !input.ephemeral
}

/** The other account folder holding this chat's transcript, which a launch from `claudeConfigDir`
 *  refuses as history in another account; null when none does. */
export async function claudeTranscriptHomeElsewhere(input: {
  router: Pick<ClaudeProfileRouter, 'accountHomes' | 'systemDefaultHome'> | undefined
  providerSessionId: string
  claudeConfigDir: string
  recordHome: string
  /** The home the chat last ran in, which may hold its transcript or rewind fork. */
  launchedHome?: string
  cwd?: string
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
}): Promise<string | null> {
  const { router, providerSessionId, claudeConfigDir, cwd } = input
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection
      ? chatHomes
      : []
  for (const home of new Set(otherHomes.filter((home) => home !== claudeConfigDir))) {
    if (await hasTranscript({ providerSessionId, claudeConfigDir: home, cwd })) {
      return home
    }
  }
  return null
}
