import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  AgentConversationCopyError,
  AgentConversationNotCopiedError
} from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import {
  claudeLaunchAccountHome,
  followsDesktopClaudeSelection
} from '../structured/launch/claude-launch-account'
import { claudeLastLaunchedHome } from '../structured/launch/claude-structured-launch-home'
import { materializeClaudeConversationTranscript } from './claude-rewind-transcript'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeForkCheckpoint } from './claude-conversation-fork-boundary'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'

// Claude names a longer path's bucket with a hash Orca cannot reproduce.
const CLAUDE_PLAIN_BUCKET_NAME_MAX_LENGTH = 200

/** Claude resumes a chat only from its working folder's bucket, so a copy for another worktree goes there. */
export async function claudeDestinationBucket(
  destinationCwd: string | undefined
): Promise<string | null> {
  if (destinationCwd === undefined) {
    return null
  }
  const bucket = encodeClaudeProjectPath(await claudeProjectCwd(destinationCwd))
  if (bucket.length > CLAUDE_PLAIN_BUCKET_NAME_MAX_LENGTH) {
    throw new AgentConversationCopyError(
      'Claude cannot copy this chat into a worktree with such a long path. Use a shorter worktree path, then try again.'
    )
  }
  return bucket
}

// Claude files a chat under realpath(cwd); a folder workspace keeps the path it was added by, maybe a symlink.
async function claudeProjectCwd(cwd: string): Promise<string> {
  // Skip WSL UNC paths (ungated 9P touch) and a distro's Linux path, which Windows cannot resolve.
  if (isWslUncPath(cwd) || (process.platform === 'win32' && cwd.startsWith('/'))) {
    return cwd
  }
  return realpath(cwd).catch(() => cwd)
}

/** The saved transcript a fork checkpoint names: the fork's launch home first, then where the chat last ran, then its record home. */
export async function resolveClaudeForkSource(input: {
  checkpoint: ClaudeForkCheckpoint | undefined
  accountHome: AgentSessionAccountHome
  record?: AgentSessionRecord
  destinationHome?: string
  signal: AbortSignal
}): Promise<{
  sourcePath: string
  sourceSessionId: string
  checkpoint: ClaudeForkCheckpoint
} | null> {
  const { checkpoint, signal } = input
  const sourceSessionId =
    checkpoint?.beforeMessage?.sessionId ??
    checkpoint?.rootMessage?.sessionId ??
    checkpoint?.throughMessage?.sessionId
  if (!checkpoint || !sourceSessionId) {
    return null
  }
  const router = getClaudeProfileRouter()
  const lastLaunchedHome = input.record && claudeLastLaunchedHome(input.record)
  const homes = new Set([
    ...(input.destinationHome ? [input.destinationHome] : []),
    ...(lastLaunchedHome ? [lastLaunchedHome] : []),
    requireLegacyAgentSessionAccountHome(input.accountHome).path,
    ...(router ? [...router.accountHomes(), router.systemDefaultHome()] : [])
  ])
  for (const home of homes) {
    signal.throwIfAborted()
    const sourcePath = await resolveSessionFilePath(
      'claude',
      sourceSessionId,
      { claudeProjectsDir: join(home, 'projects'), strictErrors: true },
      signal
    )
    if (sourcePath) {
      return { sourcePath, sourceSessionId, checkpoint }
    }
  }
  return null
}

export async function copyClaudeConversation(
  input: StructuredAgentSessionConversationCopyInput,
  launchEnv: Record<string, string>
): ReturnType<NonNullable<StructuredAgentSessionAdapter['copyConversation']>> {
  const unavailable = () =>
    new AgentConversationNotCopiedError(
      'Claude could not find the saved context for this response. Open the source chat and try again.',
      'savedConversationMissing'
    )
  const signal = AbortSignal.any([
    AbortSignal.timeout(60_000),
    ...(input.signal ? [input.signal] : [])
  ])
  const recordHome = requireLegacyAgentSessionAccountHome(input.accountHome).path
  const destinationBucket = await claudeDestinationBucket(input.destinationCwd)
  // A branch is a new chat: write its fork where its launch will look.
  const destinationHome = await claudeLaunchAccountHome(
    getClaudeProfileRouter(),
    launchEnv,
    recordHome,
    await followsDesktopClaudeSelection(launchEnv)
  )
  const source = await resolveClaudeForkSource({
    checkpoint: input.checkpoint,
    accountHome: input.accountHome,
    ...(input.record ? { record: input.record } : {}),
    destinationHome,
    signal
  })
  if (!source) {
    throw unavailable()
  }
  return (
    (await materializeClaudeConversationTranscript({
      ...source,
      destinationDirectory: join(
        destinationHome,
        'projects',
        destinationBucket ?? basename(dirname(source.sourcePath))
      ),
      ...(input.destinationCwd !== undefined ? { rewriteCwd: input.destinationCwd } : {}),
      title: input.title,
      signal
    })) ?? Promise.reject(unavailable())
  )
}
