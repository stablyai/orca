import { ClaudeSessionContinuationTracker } from '../../../../shared/agent-hook-listener/claude-session-continuation'
import { isClaudeSessionId } from '../../../../shared/agent-hook-listener/claude-job-state'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  claudeResumesBackgroundSession,
  probeRecentClaudeCliVersion
} from '../../../claude/cli-capabilities/claude-hook-event-versions'
import { CLAUDE_CLI_FLAG_PROBE_BUDGET_MS } from '../../../claude/cli-capabilities/claude-cli-flag-support'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { admitResumeSpawn } from './saved-resume-admission'

type SavedClaudeResumeLaunch = {
  command: string | undefined
  env: Record<string, string> | undefined
  /** The session the launch now resumes, when it differs from the saved one. */
  followedSession?: AgentProviderSessionMetadata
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
    paneKey: string | null | undefined
    resumeProviderSession: AgentProviderSessionMetadata | undefined
    command: string | undefined
    env: Record<string, string> | undefined
  },
  runtime: OrcaRuntimeService | undefined
): Promise<SavedClaudeResumeLaunch> | null {
  const session = normalizeAgentProviderSession(args.resumeProviderSession)
  const { command } = args
  const sequenced = args.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (
    args.launchAgent !== 'claude' ||
    args.resumeOrigin !== 'saved' ||
    args.connectionId ||
    !session ||
    // Both ids are UUIDs, so swapping one for the other keeps any shell's quoting intact.
    !isClaudeSessionId(session.id) ||
    ![command, sequenced].some((text) => text?.includes(session.id))
  ) {
    return null
  }
  return new ClaudeSessionContinuationTracker().resolve(session).then(async (next) => {
    // Another pane or a native chat holding the moved conversation owns it; keep the saved id.
    if (
      !next ||
      runtime
        ?.getAgentRowsForProviderSession('claude', next)
        .some((row) => row.paneKey !== args.paneKey) ||
      (
        await admitResumeSpawn(
          runtime,
          { launchAgent: 'claude', resumeOrigin: 'saved', resumeProviderSession: next },
          null
        )
      )?.verdict !== 'admitted' ||
      // The moved conversation may still run in the background, which an older CLI refuses to resume.
      !claudeResumesBackgroundSession(
        await withTimeout(
          resolveClaudeCommandAsync().then(probeRecentClaudeCliVersion),
          CLAUDE_CLI_FLAG_PROBE_BUDGET_MS,
          null
        )
      )
    ) {
      return { command, env: args.env }
    }
    const follow = (text: string): string => text.replaceAll(session.id, next.id)
    return {
      command: command && follow(command),
      env: sequenced
        ? { ...args.env, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: follow(sequenced) }
        : args.env,
      followedSession: next
    }
  })
}
