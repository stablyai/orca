import { getAgentForkArgv, getAgentResumeArgv } from './agent-resume-argv'
import type {
  AgentProviderSessionMetadata,
  ResumableTuiAgent
} from '../../agent-session/lifecycle/agent-session-resume'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import { buildSleepingAgentLaunchConfig } from '../../agent-session/lifecycle/resume/sleeping-agent-launch-config'
import { resolveAgentLaunchCommand, withAgentTerminalInputArgs } from './tui-agent-launch-command'
import { startupUpdatePromptSuppression } from './agent-startup-update-prompt'
import type { AgentStartupPlan } from './tui-agent-startup'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { withPowerShellCallOperator } from './powershell-call-operator'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import { buildAgentResumeLaunchCommand } from './agent-resume-launch-command'
import { buildAiVaultResumeShellCommand } from '../../ai-vault/resume/ai-vault-resume-command'
import { normalizeRuntimePathForComparison } from '../../file-access/cross-platform-path'
import { parseWslUncPath } from '../../file-access/wsl-paths'
import { dropRecordedAgentPermissionArgs } from '../permissions/tui-agent-permission-lift'
import { claudeResumeFolderPrefix, type ClaudeResumeFolder } from './claude-resume-folder'
import {
  agentSessionRecordedOnAnotherOs,
  sessionPathUnopenableOnHost
} from './agent-resume-recorded-os'

// These open their session by path (Hermes by store), which reads across the WSL boundary.
const OPENS_SESSION_BY_PATH: ReadonlySet<TuiAgent> = new Set(['pi', 'prime-agent', 'omp', 'hermes'])

export function buildAgentResumeStartupPlan(args: {
  agent: ResumableTuiAgent
  providerSession: AgentProviderSessionMetadata
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  agentCommand?: string | null
  ompResumeFilePath?: string | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: boolean
  isRemote?: boolean
  /** The caller chose the terminal folder on purpose, so Codex must not ask for the recorded one. */
  resumeInLaunchCwd?: boolean
  /** Folder the resume shell starts in; an agent recorded elsewhere is resumed from its own folder (#16960). */
  launchCwd?: string | null
  /** Open a copy of the conversation instead of re-entering it; null for agents that cannot. */
  fork?: boolean
  /** OS that runs the agent when `platform` only picks quoting; null when unreported. */
  agentHostPlatform?: NodeJS.Platform | null
  /** Claude only: the folder this one launch runs in, over the pane's selected account. */
  claudeResumeFolder?: ClaudeResumeFolder
  /** The shell typing the launch line, by name (`zsh`, `fish`); unset when unknown. */
  typedLineShell?: string
  /** Worker reopens replay the launch recipe's permission flag instead of stripping it (#63218). */
  preserveRecordedPermissions?: boolean
}): AgentStartupPlan | null {
  const resumeArgv = args.fork
    ? getAgentForkArgv(args.agent, args.providerSession)
    : getAgentResumeArgv(args.agent, args.providerSession, args.ompResumeFilePath)
  if (!resumeArgv) {
    return null
  }
  // Why: WSL and Windows chats can't resume on each other by id, nor open the other's Linux session path.
  const { cwd, transcriptPath } = args.providerSession
  const agentHostPlatform =
    args.agentHostPlatform === undefined ? args.platform : args.agentHostPlatform
  const opensByPath = OPENS_SESSION_BY_PATH.has(args.agent)
  const openedPath =
    args.agent === 'omp' ? args.ompResumeFilePath?.trim() || transcriptPath : transcriptPath
  if (
    agentSessionRecordedOnAnotherOs(
      { cwd, transcriptPath: opensByPath ? undefined : transcriptPath },
      agentHostPlatform
    ) ||
    (opensByPath &&
      args.agent !== 'hermes' &&
      sessionPathUnopenableOnHost(openedPath, agentHostPlatform))
  ) {
    return null
  }
  // Codex otherwise asks for its old folder, even if deleted (#17745). Keep before resume so argv removal preserves the folder choice.
  const argv =
    args.agent === 'codex' && args.resumeInLaunchCwd
      ? [resumeArgv[0], '-c', 'tui.resume_cwd=current', ...resumeArgv.slice(1)]
      : resumeArgv
  const shell = resolveStartupShell(args.platform, args.shell)
  // Why: Codex restores a resumed thread's saved permissions unless the launch passes one, so
  // replaying Orca's launch-time flag would undo a change made inside the session (#10886).
  // Orchestration worker reopens opt in to `preserveRecordedPermissions` to keep their original launch mode (#63218).
  const recorded =
    args.agent === 'codex' && !args.fork && !args.preserveRecordedPermissions
      ? dropRecordedAgentPermissionArgs(args.agent, args, shell)
      : args
  const resolvedAgentCommand = recorded.agentCommand?.trim()
  const baseCommand = resolvedAgentCommand
    ? ({
        ok: true,
        command: withAgentTerminalInputArgs(
          resolvedAgentCommand,
          args.agent,
          args.agentHostPlatform === undefined ? args.platform : args.agentHostPlatform,
          shell
        ),
        resumeLaunch: { agentCommand: resolvedAgentCommand },
        appliedSessionOptions: {}
      } as const)
    : resolveAgentLaunchCommand({
        agent: args.agent,
        cmdOverrides: args.cmdOverrides,
        platform: args.platform,
        shell,
        agentArgs: recorded.agentArgs,
        sessionOptions: args.sessionOptions,
        sessionOptionsOverrideAgentArgs: args.sessionOptionsOverrideAgentArgs,
        isRemote: args.isRemote,
        agentHostPlatform: args.agentHostPlatform
      })
  if (!baseCommand.ok) {
    return null
  }
  const launchConfig = buildSleepingAgentLaunchConfig({
    ...args,
    agentArgs: recorded.agentArgs,
    ...baseCommand.resumeLaunch
  })
  // Orca starts every resume and often types into it, so an update screen must not take that Enter.
  const suppression = startupUpdatePromptSuppression(args.agent)
  const suppressedCommand = suppression.args.length
    ? `${baseCommand.command} ${suppression.args.map((arg) => quoteStartupArg(arg, shell)).join(' ')}`
    : baseCommand.command
  // Last step on the agent line, so the head-parsing steps above see the program, not `&`.
  const agentLaunch = withPowerShellCallOperator(
    buildAgentResumeLaunchCommand(args.agent, suppressedCommand, argv, shell),
    args.shell
  )
  const resumeCommand = `${claudeResumeFolderPrefix(args.claudeResumeFolder, shell, args.typedLineShell)}${agentLaunch}`
  const env = suppression.env ? { ...args.agentEnv, ...suppression.env } : args.agentEnv
  const agentCwd = args.providerSession.cwd
  const launchCommand =
    agentCwd && args.launchCwd && !args.resumeInLaunchCwd && !isSameFolder(agentCwd, args.launchCwd)
      ? buildAiVaultResumeShellCommand({
          resumeCommand,
          cwd: agentCwd,
          platform: args.platform,
          shell
        })
      : resumeCommand
  const applied = baseCommand.appliedSessionOptions
  return {
    agent: args.agent,
    launchCommand,
    expectedProcess: TUI_AGENT_CONFIG[args.agent].expectedProcess,
    followupPrompt: null,
    launchConfig,
    ...(args.agent === 'codex' ? { startupCommandDelivery: 'shell-ready' as const } : {}),
    ...(Object.keys(applied).length > 0 ? { sessionOptions: { ...applied } } : {}),
    ...(env ? { env: { ...env } } : {})
  }
}

/** WSL panes start at a UNC path while the agent reports its Linux path. */
function isSameFolder(agentCwd: string, launchCwd: string): boolean {
  const launchPath = parseWslUncPath(launchCwd)?.linuxPath ?? launchCwd
  return (
    normalizeRuntimePathForComparison(agentCwd) === normalizeRuntimePathForComparison(launchPath)
  )
}
