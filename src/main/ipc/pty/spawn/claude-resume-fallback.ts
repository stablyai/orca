import {
  buildAgentResumeLaunchCommand,
  findClaudeExecutableIndex
} from '#shared/agent-launch/startup/agent-resume-launch-command'
import { getAgentForkArgv } from '#shared/agent-launch/startup/agent-resume-argv'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { ClaudeSessionContinuationTracker } from '#shared/agent-hook-listener/claude-session-continuation'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type ClaudeResumeInput = Pick<
  PtySpawnLaunchOptionsInput,
  'codexRuntime' | 'expectedWslDistro' | 'cwd'
> & {
  args: Pick<
    PtySpawnLaunchOptionsInput['args'],
    'connectionId' | 'launchConfig' | 'resumeProviderSession'
  >
}

/**
 * Claude writes no transcript for a session nothing was sent in, so resuming its id fails with
 * "No conversation found". A fork reopens its parent's copy, as the pane first did (#72389); any
 * other session starts again under its own id (#81800). Only a transcript proven absent changes the
 * launch; anything unreadable keeps the resume as built.
 */
export async function withClaudeResumeFallback(
  input: ClaudeResumeInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell
): Promise<string | undefined> {
  const parentId = input.args.launchConfig?.forkParentSessionId
  const session = input.args.resumeProviderSession
  if (
    !command ||
    agent !== 'claude' ||
    !session ||
    session.key !== 'session_id' ||
    session.id === parentId ||
    // An SSH pane's transcript is on its host, which main serves no filesystem for; a paired
    // runtime host runs this check itself. Re-forking a prompted fork would hide its conversation.
    input.args.connectionId
  ) {
    return command
  }
  const tokenized = tokenizeStartupCommand(command, shell)
  if (
    !tokenized.ok ||
    findClaudeExecutableIndex(tokenized.tokens, shell) === -1 ||
    !(await claudeTranscriptAbsent(input, session))
  ) {
    return command
  }
  const argv = parentId
    ? getAgentForkArgv('claude', { key: 'session_id', id: parentId })
    : await unpromptedSessionArgv(session)
  return argv ? buildAgentResumeLaunchCommand('claude', command, argv, shell) : command
}

async function unpromptedSessionArgv(
  session: AgentProviderSessionMetadata
): Promise<string[] | null> {
  // Without a recorded path the transcript may be in a folder Orca does not search.
  if (!session.transcriptPath) {
    return null
  }
  // A moved conversation has its transcript under another id, which only a resume can open.
  const moved = await new ClaudeSessionContinuationTracker().resolve(session)
  return moved ? null : ['claude', '--session-id', session.id]
}

async function claudeTranscriptAbsent(
  input: ClaudeResumeInput,
  session: AgentProviderSessionMetadata
): Promise<boolean> {
  const wslDistro = input.expectedWslDistro?.trim() || null
  try {
    if (input.codexRuntime === 'wsl' || wslDistro) {
      // A WSL Claude's transcript is its recorded guest path, readable only while the distro runs.
      if (!wslDistro || !session.transcriptPath) {
        return false
      }
      const { isWslDistroRunning } =
        await import('../../../wsl/discovery/wsl-background-distro-gate')
      if (!(await isWslDistroRunning(wslDistro))) {
        return false
      }
    }
    const { resolveSessionFilePath } = await import('../../../native-chat/session-file-resolver')
    const transcript = await resolveSessionFilePath('claude', session.id, {
      cwd: input.cwd,
      hostOnly: true,
      // A failed read throws instead of reading as a miss, so it keeps the resume as built.
      strictErrors: true,
      transcriptPath: session.transcriptPath,
      ...(wslDistro ? { wslDistro } : {})
    })
    return transcript === null
  } catch {
    return false
  }
}
