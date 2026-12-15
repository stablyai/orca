import { join } from 'node:path'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
import { adoptClaudeTranscriptIntoIsolatedAccount } from './claude-isolated-history-adoption'
import type { ClaudeAccountBinding } from '../../../../shared/agent-accounts/claude/claude-account-binding'

/** Follow the chat's or project's account, else the current selection, and pin its environment
 *  for this launch. */
export async function resolveClaudeStructuredLaunchHome(
  router: ClaudeProfileRouter | undefined,
  env: Record<string, string>,
  recordHome: string,
  workspaceId?: string,
  sessionAccount?: ClaudeAccountBinding | null
): Promise<string> {
  return (
    await prepareClaudeLaunchAccount(router, env, recordHome, false, workspaceId, sessionAccount)
  ).home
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
  if (router && (await adoptClaudeTranscriptIntoIsolatedAccount({ ...input, router }))) {
    return true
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
