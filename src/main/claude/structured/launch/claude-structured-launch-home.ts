import { realpath } from 'node:fs/promises'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { resolveSessionFilePath } from '../../../native-chat/session-file-resolver'
import { joinClaudeProjectsPath } from '../../../native-chat/transcript-discovery/session-file-resolver-claude-probe'
import { prepareClaudeLaunchAccount } from './claude-launch-account'
import {
  adoptClaudeTranscriptIntoIsolatedAccount,
  finishPendingClaudeTranscriptAdoption
} from './claude-isolated-history-adoption'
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

/** Where the chat last ran; launches follow the selection, so it can differ from the record's home. */
export function claudeLastLaunchedHome(record: AgentSessionRecord): string | undefined {
  const launched = record.launchedAccount?.accountHome
  return launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined
}

async function claudeTranscriptExists(input: {
  providerSessionId: string
  claudeConfigDir: string
  cwd?: string
  cwdBucketOnly?: boolean
}): Promise<boolean> {
  const path = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: joinClaudeProjectsPath(input.claudeConfigDir, 'projects'),
    cwd: input.cwd,
    cwdBucketOnly: input.cwdBucketOnly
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
  followDesktopSelection?: boolean
  hasTranscript?: typeof claudeTranscriptExists
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd, cwdBucketOnly } = input
  const hasHistory = input.leafUuid !== null || input.adopted === true
  if (!input.ephemeral && !router && !input.followDesktopSelection && hasHistory) {
    return true
  }
  const hasTranscript = input.hasTranscript ?? claudeTranscriptExists
  if (router) {
    // A move whose source removal failed published the transcript; finish it before the fast path.
    await finishPendingClaudeTranscriptAdoption({ providerSessionId, claudeConfigDir })
  }
  if (await hasTranscript({ providerSessionId, claudeConfigDir, cwd, cwdBucketOnly })) {
    return true
  }
  if (!hasHistory && !input.followDesktopSelection) {
    return false
  }
  if (router && (await adoptClaudeTranscriptIntoIsolatedAccount({ ...input, router }))) {
    return true
  }
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection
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
    if (await hasTranscript({ providerSessionId, claudeConfigDir: home, cwd, cwdBucketOnly })) {
      throw new AgentSessionPreSpawnError(
        new Error('claude transcript is not in the selected account'),
        { reason: 'historyInOtherAccount' }
      )
    }
  }
  // Ephemeral runs write no transcript, so a saved leaf starts fresh when no home holds one.
  return hasHistory && !input.ephemeral
}
