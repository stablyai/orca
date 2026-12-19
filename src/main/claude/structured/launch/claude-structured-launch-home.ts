import { join } from 'node:path'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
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
export function claudeLastLaunchedHome(record: AgentSessionRecord): string | undefined {
  const launched = record.launchedAccount?.accountHome
  return launched && isLegacyAgentSessionAccountHome(launched) ? launched.path : undefined
}

type ClaudeTranscriptPresence = 'present' | 'absent' | 'unknown'

async function claudeTranscriptPresence(input: {
  providerSessionId: string
  claudeConfigDir: string
  cwd?: string
}): Promise<ClaudeTranscriptPresence> {
  try {
    const path = await resolveSessionFilePath('claude', input.providerSessionId, {
      claudeProjectsDir: join(input.claudeConfigDir, 'projects'),
      cwd: input.cwd,
      strictErrors: true
    })
    return path !== null ? 'present' : 'absent'
  } catch (error) {
    // An incomplete read is not proof the file is gone. WSL refusals still fail the launch.
    if (error instanceof WslTranscriptFsError) {
      throw error
    }
    return 'unknown'
  }
}

/** Resume while this account still has the transcript. A missing file starts fresh; another account's copy is refused. */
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
  /** Ephemeral runs write no transcript, so an unreadable folder still starts fresh. */
  ephemeral?: boolean
  followDesktopSelection?: boolean
  hasTranscript?: (lookup: {
    providerSessionId: string
    claudeConfigDir: string
    cwd?: string
  }) => Promise<boolean>
}): Promise<boolean> {
  const { router, providerSessionId, claudeConfigDir, cwd } = input
  const presence = async (home: string): Promise<ClaudeTranscriptPresence> => {
    if (!input.hasTranscript) {
      return claudeTranscriptPresence({ providerSessionId, claudeConfigDir: home, cwd })
    }
    const found = await input.hasTranscript({ providerSessionId, claudeConfigDir: home, cwd })
    return found ? 'present' : 'absent'
  }
  const here = await presence(claudeConfigDir)
  if (here === 'present') {
    return true
  }
  if (input.leafUuid === null && !input.followDesktopSelection) {
    return false
  }
  const chatHomes = [input.recordHome, ...(input.launchedHome ? [input.launchedHome] : [])]
  const otherHomes = router
    ? [...chatHomes, ...router.accountHomes(), router.systemDefaultHome()]
    : input.followDesktopSelection
      ? chatHomes
      : []
  let otherUnreadable = false
  for (const home of new Set(otherHomes.filter((home) => home !== claudeConfigDir))) {
    const found = await presence(home)
    if (found === 'present') {
      throw new AgentSessionPreSpawnError(
        new Error('claude transcript is not in the selected account'),
        { reason: 'historyInOtherAccount' }
      )
    }
    if (found === 'unknown') {
      otherUnreadable = true
    }
  }
  // An unreadable folder may still hold the file; --session-id would collide with it.
  // Ephemeral runs never write one, so an unread folder still starts fresh.
  if ((here === 'unknown' || otherUnreadable) && !input.ephemeral) {
    return true
  }
  return false
}
