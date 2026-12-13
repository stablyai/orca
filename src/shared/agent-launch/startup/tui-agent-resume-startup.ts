import { VIBE_RESUME_FILE_ENV } from '../environment/managed-data-account-resume'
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
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import { withPowerShellCallOperator } from './powershell-call-operator'
import { recordedAgentCommandHead } from './recorded-agent-command-head'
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
  /** Session options replace the recorded command's and the session's own choices (worker follow-up); cold restores leave it unset so picker changes keep the saved launch. */
  sessionOptionsOverrideRecordedCommand?: boolean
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
}): AgentStartupPlan | null {
  const sessionArgv = (session: AgentProviderSessionMetadata): string[] | null =>
    args.fork
      ? getAgentForkArgv(args.agent, session)
      : getAgentResumeArgv(args.agent, session, args.ompResumeFilePath)
  const resumeArgv = sessionArgv(args.providerSession)
  if (!resumeArgv) {
    return null
  }
  // Why: WSL and Windows chats can't resume on each other by id, nor open the other's Linux session path.
  const { cwd, transcriptPath } = args.providerSession
  const agentHostPlatform =
    args.agentHostPlatform === undefined ? args.platform : args.agentHostPlatform
  if (
    args.agent === 'mistral-vibe' &&
    (args.isRemote ||
      agentHostPlatform !== 'darwin' ||
      !cwd ||
      !transcriptPath?.startsWith('/') ||
      !cwd.startsWith('/'))
  ) {
    return null
  }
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
  const shell = resolveStartupShell(args.platform, args.shell)
  // Why: Codex restores a resumed thread's saved permissions unless the launch passes one, so
  // replaying Orca's launch-time flag would undo a change made inside the session (#10886).
  const recorded =
    args.agent === 'codex' && !args.fork
      ? dropRecordedAgentPermissionArgs(args.agent, args, shell)
      : args
  const resolvedAgentCommand = recorded.agentCommand?.trim()
  const overridesSession = Boolean(
    args.sessionOptionsOverrideRecordedCommand && args.sessionOptions
  )
  const peeled =
    resolvedAgentCommand && overridesSession
      ? peelRecordedAgentCommand(resolvedAgentCommand, recorded.agentArgs, shell)
      : null
  const baseCommand =
    resolvedAgentCommand && !peeled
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
          cmdOverrides: peeled
            ? { ...args.cmdOverrides, [args.agent]: peeled.head }
            : args.cmdOverrides,
          platform: args.platform,
          shell,
          agentArgs: peeled ? peeled.agentArgs : recorded.agentArgs,
          sessionOptions: args.sessionOptions,
          sessionOptionsOverrideAgentArgs: peeled ? true : args.sessionOptionsOverrideAgentArgs,
          isRemote: args.isRemote,
          agentHostPlatform: args.agentHostPlatform
        })
  if (!baseCommand.ok) {
    return null
  }
  if (args.agent === 'mistral-vibe') {
    // Only a direct native launch guarantees the recorded host, account and directory.
    const originalCommand = resolvedAgentCommand
      ? recorded.agentCommand
      : args.cmdOverrides[args.agent]
    if (
      [originalCommand, baseCommand.command].some((command) => command && /[\0\r\n]/.test(command))
    ) {
      return null
    }
    const parsed = tokenizeStartupCommand(baseCommand.command, shell, { rejectExpansions: true })
    if (
      shell !== 'posix' ||
      !parsed.ok ||
      parsed.spans.some((span) => span.divergesFromShell) ||
      !(parsed.tokens[0] === 'vibe' || /^\/.*\/vibe$/.test(parsed.tokens[0]))
    ) {
      return null
    }
    for (let i = 1; i < parsed.tokens.length; i++) {
      const arg = parsed.tokens[i]
      if (['--auto-approve', '--yolo', '--smart-approve'].includes(arg)) {
        continue
      }
      if (!/^--(?:model|thinking|agent|approval-policy|enabled-tools)(?:=.+)?$/.test(arg)) {
        return null
      }
      if (!arg.includes('=') && (!parsed.tokens[++i] || parsed.tokens[i].startsWith('-'))) {
        return null
      }
    }
  }
  // The applied effort replaces the one the session last reported, so Claude gets a single --effort.
  const effectiveResumeArgv =
    overridesSession && args.providerSession.effort && 'effort' in baseCommand.appliedSessionOptions
      ? (sessionArgv({ ...args.providerSession, effort: undefined }) ?? resumeArgv)
      : resumeArgv
  // Codex otherwise asks for its old folder, even if deleted (#17745). Keep before resume so argv removal preserves the folder choice.
  const argv =
    args.agent === 'codex' && args.resumeInLaunchCwd
      ? [effectiveResumeArgv[0], '-c', 'tui.resume_cwd=current', ...effectiveResumeArgv.slice(1)]
      : args.agent === 'mistral-vibe' && cwd
        ? [effectiveResumeArgv[0], '--workdir', cwd, ...effectiveResumeArgv.slice(1)]
        : effectiveResumeArgv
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
  // Vibe resolves a relative save_dir against the process cwd before applying --workdir.
  const enterRecordedCwd =
    args.agent === 'mistral-vibe' || (args.launchCwd && !args.resumeInLaunchCwd)
  const launchCommand =
    agentCwd && enterRecordedCwd && (!args.launchCwd || !isSameFolder(agentCwd, args.launchCwd))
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
    ...(args.agent === 'mistral-vibe' && transcriptPath
      ? { env: { ...env, [VIBE_RESUME_FILE_ENV]: transcriptPath } }
      : env
        ? { env: { ...env } }
        : {})
  }
}

/** Split a recorded command into its program and saved args so session options can replace earlier model/effort flags; a command not built from its args stays whole, as an override that refuses conflicting flags. */
function peelRecordedAgentCommand(
  command: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): { head: string; agentArgs: string } {
  const head = recordedAgentCommandHead(command, agentArgs, shell)
  return head === null
    ? { head: command, agentArgs: '' }
    : { head, agentArgs: agentArgs?.trim() ?? '' }
}

/** WSL panes start at a UNC path while the agent reports its Linux path. */
function isSameFolder(agentCwd: string, launchCwd: string): boolean {
  const launchPath = parseWslUncPath(launchCwd)?.linuxPath ?? launchCwd
  return (
    normalizeRuntimePathForComparison(agentCwd) === normalizeRuntimePathForComparison(launchPath)
  )
}
