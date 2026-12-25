import {
  buildAgentResumeLaunchCommand,
  findClaudeExecutableIndex
} from '../../../../shared/agent-launch/startup/agent-resume-launch-command'
import { getAgentForkArgv } from '../../../../shared/agent-launch/startup/agent-resume-argv'
import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import {
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type ForkResumeInput = Pick<
  PtySpawnLaunchOptionsInput,
  'codexRuntime' | 'expectedWslDistro' | 'cwd'
> & {
  args: Pick<
    PtySpawnLaunchOptionsInput['args'],
    'connectionId' | 'launchConfig' | 'resumeProviderSession'
  >
}

export type ClaudeForkResumeFallback = {
  command: string | undefined
  /** The never-prompted resume was stripped, so spawn commit must not publish the old session. */
  resumeArgvDropped: boolean
}

function keepClaudeResume(command: string | undefined): ClaudeForkResumeFallback {
  return { command, resumeArgvDropped: false }
}

/**
 * Claude writes no transcript until the first message, so `--resume` of that id fails with
 * "No conversation found" (#72389, #81800). A transcript-less fork reopens the parent copy;
 * a never-prompted ordinary session starts fresh with the same launch flags. Only a transcript
 * proven absent changes the launch; anything unreadable keeps the resume as built.
 */
export async function withClaudeForkResumeFallback(
  input: ForkResumeInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell
): Promise<ClaudeForkResumeFallback> {
  const parentId = input.args.launchConfig?.forkParentSessionId
  const session = input.args.resumeProviderSession
  if (
    !command ||
    agent !== 'claude' ||
    !session ||
    session.key !== 'session_id' ||
    // An SSH pane's transcript is on its host, which main serves no filesystem for; a paired
    // runtime host runs this check itself. Re-forking a prompted fork would hide its conversation.
    input.args.connectionId
  ) {
    return keepClaudeResume(command)
  }
  const tokenized = tokenizeStartupCommand(command, shell)
  if (!tokenized.ok || findClaudeExecutableIndex(tokenized.tokens, shell) === -1) {
    return keepClaudeResume(command)
  }
  if (!(await claudeTranscriptAbsent(input, session))) {
    return keepClaudeResume(command)
  }
  if (parentId) {
    if (session.id === parentId) {
      return keepClaudeResume(command)
    }
    const parentForkArgv = getAgentForkArgv('claude', { key: 'session_id', id: parentId })
    return keepClaudeResume(
      parentForkArgv
        ? buildAgentResumeLaunchCommand('claude', command, parentForkArgv, shell)
        : command
    )
  }
  const dropped = dropAgentResumeArgvFromCommand({
    command,
    agent: 'claude',
    providerSession: session
  })
  return dropped.status === 'dropped'
    ? { command: dropped.command, resumeArgvDropped: true }
    : keepClaudeResume(command)
}

/** Sequenced startup is evaluated by the wrapper, so rewrite the same missing resume in env. */
export async function applyClaudeResumeLaunchRewrite(
  input: ForkResumeInput,
  command: string | undefined,
  agent: string | undefined,
  shell: AgentStartupShell,
  env: Record<string, string>
): Promise<ClaudeForkResumeFallback> {
  const claudeResume = await withClaudeForkResumeFallback(input, command, agent, shell)
  let resumeArgvDropped = claudeResume.resumeArgvDropped
  const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const session = input.args.resumeProviderSession
  if (sequenced && session) {
    if (resumeArgvDropped) {
      const droppedSequenced = dropAgentResumeArgvFromCommand({
        command: sequenced,
        agent: 'claude',
        providerSession: session
      })
      if (droppedSequenced.status === 'dropped') {
        env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = droppedSequenced.command
      }
    } else {
      const sequencedResume = await withClaudeForkResumeFallback(input, sequenced, agent, shell)
      if (sequencedResume.command && sequencedResume.command !== sequenced) {
        env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = sequencedResume.command
      }
      resumeArgvDropped = sequencedResume.resumeArgvDropped
    }
  }
  return { command: claudeResume.command, resumeArgvDropped }
}

async function claudeTranscriptAbsent(
  input: ForkResumeInput,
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
