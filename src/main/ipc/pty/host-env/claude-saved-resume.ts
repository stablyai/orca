import {
  ClaudeSessionContinuationTracker,
  isClaudeSessionId
} from '../../../../shared/agent-hook-listener/claude-session-continuation'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'

type SavedClaudeResumeLaunch = {
  command: string | undefined
  env: Record<string, string> | undefined
}

/**
 * Claude Code continues a conversation moved to the background under a new id, recorded only as a
 * `continued-in` line in the old transcript; restoring the saved id would reopen the frozen copy.
 * Null when the launch is not a local restore of a Claude session, so other spawns stay synchronous.
 */
export function followSavedClaudeResume(
  args: {
    launchAgent: unknown
    resumeOrigin: unknown
    connectionId: string | null | undefined
    resumeProviderSession: AgentProviderSessionMetadata | undefined
    command: string | undefined
    env: Record<string, string> | undefined
  },
  heldElsewhere: (session: AgentProviderSessionMetadata) => boolean
): Promise<SavedClaudeResumeLaunch> | null {
  const session = normalizeAgentProviderSession(args.resumeProviderSession)
  const command = args.command
  if (
    args.launchAgent !== 'claude' ||
    args.resumeOrigin !== 'saved' ||
    args.connectionId ||
    !session ||
    // Both ids are UUIDs, so swapping one for the other keeps any shell's quoting intact.
    !isClaudeSessionId(session.id) ||
    !command?.includes(session.id)
  ) {
    return null
  }
  return new ClaudeSessionContinuationTracker().resolve(session).then((next) => {
    // A pane already showing the moved conversation owns it; resuming it here too would fork it.
    if (!next || heldElsewhere(next)) {
      return { command, env: args.env }
    }
    const follow = (text: string): string => text.replaceAll(session.id, next.id)
    const sequenced = args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
    return {
      command: follow(command),
      env: sequenced
        ? { ...args.env, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: follow(sequenced) }
        : args.env
    }
  })
}
