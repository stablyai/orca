import { basename, dirname, join } from 'node:path'
import { requireLegacyAgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'
import { claudeCopyAccountEnv } from '../../claude-accounts/profiles/routing/claude-copy-account-env'
import { getClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { AgentConversationNotCopiedError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import {
  claudeLaunchAccountHome,
  followsDesktopClaudeSelection
} from '../structured/launch/claude-launch-account'
import { claudeLastLaunchedHome } from '../structured/launch/claude-structured-launch-home'
import { materializeClaudeConversationTranscript } from './claude-rewind-transcript'

export async function copyClaudeConversation(
  input: StructuredAgentSessionConversationCopyInput,
  launchEnv: Record<string, string>
): ReturnType<NonNullable<StructuredAgentSessionAdapter['copyConversation']>> {
  const checkpoint = input.checkpoint
  const sourceSessionId =
    checkpoint?.beforeMessage?.sessionId ??
    checkpoint?.rootMessage?.sessionId ??
    checkpoint?.throughMessage?.sessionId
  const unavailable = () =>
    new AgentConversationNotCopiedError(
      'Claude could not find the saved context for this response. Open the source chat and try again.',
      'savedConversationMissing'
    )
  if (!checkpoint || !sourceSessionId) {
    throw unavailable()
  }
  const signal = AbortSignal.any([
    AbortSignal.timeout(60_000),
    ...(input.signal ? [input.signal] : [])
  ])
  const recordHome = requireLegacyAgentSessionAccountHome(input.accountHome).path
  const router = getClaudeProfileRouter()
  // A branch is a new chat: write its fork where its launch will look.
  const copyEnv = claudeCopyAccountEnv(input.copyEnv, launchEnv)
  const destinationHome = copyEnv
    ? defaultClaudeConfigDir(copyEnv)
    : await claudeLaunchAccountHome(
        router,
        launchEnv,
        recordHome,
        await followsDesktopClaudeSelection(launchEnv)
      )
  const lastLaunchedHome = input.record && claudeLastLaunchedHome(input.record)
  const homes = new Set([
    // After a copy switch the destination can still hold a shorter transcript.
    ...(lastLaunchedHome && (copyEnv || input.record?.launchedAccount?.copyHome)
      ? [lastLaunchedHome]
      : []),
    destinationHome,
    ...(lastLaunchedHome ? [lastLaunchedHome] : []),
    recordHome,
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
    if (!sourcePath) {
      continue
    }
    return (
      (await materializeClaudeConversationTranscript({
        sourcePath,
        sourceSessionId,
        checkpoint,
        destinationDirectory: join(destinationHome, 'projects', basename(dirname(sourcePath))),
        title: input.title,
        signal
      })) ?? Promise.reject(unavailable())
    )
  }
  throw unavailable()
}
