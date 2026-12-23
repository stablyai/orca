import { agentArgsSetPermission } from '../permissions/agent-permission-args'
import { agentPermissionArgs } from '../permissions/tui-agent-permission-choice'
import { withoutBlockedFullAccess } from '../permissions/agent-full-access-args'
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
import {
  isAntigravityDashLeveledModel,
  removeAntigravityEffortArgs
} from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import {
  peelRecordedAgentCommand,
  resolveAntigravityLiveResumeBaseCommand
} from './antigravity-live-resume-model'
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

export function buildAgentResumeStartupPlan(requested: {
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
  /** Claude only: the session this pane's fork opened from, replayed so a transcript-less fork can reopen it (#72389). */
  forkParentSessionId?: string | null
  /** OS that runs the agent when `platform` only picks quoting; null when unreported. */
  agentHostPlatform?: NodeJS.Platform | null
  /** Claude only: the folder this one launch runs in, over the pane's selected account. */
  claudeResumeFolder?: ClaudeResumeFolder
  /** The shell typing the launch line, by name (`zsh`, `fish`); unset when unknown. */
  typedLineShell?: string
}): AgentStartupPlan | null {
  const shell = resolveStartupShell(requested.platform, requested.shell)
  const args = withoutBlockedFullAccess(requested, {
    agent: requested.agent,
    platform: requested.platform,
    shell
  })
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
  const hasSessionOptions = Boolean(
    args.sessionOptions && Object.keys(args.sessionOptions).length > 0
  )
  const liveAntigravityCommand =
    args.agent === 'antigravity' &&
    !overridesSession &&
    (Boolean(resolvedAgentCommand) || !hasSessionOptions)
      ? resolveAntigravityLiveResumeBaseCommand({
          liveModel: args.providerSession.model,
          resolvedAgentCommand,
          recordedAgentArgs: recorded.agentArgs,
          cmdOverrides: args.cmdOverrides,
          platform: args.platform,
          shell,
          isRemote: args.isRemote,
          agentHostPlatform: args.agentHostPlatform
        })
      : null
  const overrideAgentArgs =
    overridesSession &&
    isAntigravityDashLeveledModel(args.agent, args.sessionOptions?.model) &&
    args.sessionOptions?.effort === undefined
      ? removeAntigravityEffortArgs(peeled ? peeled.agentArgs : (recorded.agentArgs ?? ''), shell)
      : peeled
        ? peeled.agentArgs
        : recorded.agentArgs
  const baseCommand =
    liveAntigravityCommand ??
    (resolvedAgentCommand && !peeled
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
          agentArgs: overrideAgentArgs,
          sessionOptions: args.sessionOptions,
          sessionOptionsOverrideAgentArgs: peeled ? true : args.sessionOptionsOverrideAgentArgs,
          isRemote: args.isRemote,
          agentHostPlatform: args.agentHostPlatform
        }))
  if (!baseCommand.ok) {
    return null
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
      : effectiveResumeArgv
  const launchConfig = buildSleepingAgentLaunchConfig({
    ...args,
    agentArgs: recorded.agentArgs,
    forkParentSessionId:
      args.fork && args.agent === 'claude' ? args.providerSession.id : args.forkParentSessionId,
    ...baseCommand.resumeLaunch
  })
  // Orca starts every resume and often types into it, so an update screen must not take that Enter.
  const suppression = startupUpdatePromptSuppression(args.agent)
  const addedArgs = [...blockedCodexResumeArgs(requested, args), ...suppression.args]
  const suppressedCommand = addedArgs.length
    ? `${baseCommand.command} ${addedArgs.map((arg) => quoteStartupArg(arg, shell)).join(' ')}`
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

type RecordedLaunch = { agent: TuiAgent; agentArgs?: string | null; agentCommand?: string | null }

/** Codex restores the thread's saved full access unless the launch says otherwise, so taking the
 *  flag away is not enough: a launch the team's rule changed must ask by name. */
function blockedCodexResumeArgs(requested: RecordedLaunch, allowed: RecordedLaunch): string[] {
  if (
    allowed.agent !== 'codex' ||
    (requested.agentArgs === allowed.agentArgs && requested.agentCommand === allowed.agentCommand)
  ) {
    return []
  }
  const keepsApproval = agentArgsSetPermission(
    'codex',
    allowed.agentCommand?.trim() || allowed.agentArgs
  )
  // Codex refuses a repeated `-a`, so a launch that still names one only gets the sandbox back.
  return keepsApproval ? ['-s', 'read-only'] : agentPermissionArgs('codex', 'ask').split(' ')
}

/** WSL panes start at a UNC path while the agent reports its Linux path. */
function isSameFolder(agentCwd: string, launchCwd: string): boolean {
  const launchPath = parseWslUncPath(launchCwd)?.linuxPath ?? launchCwd
  return (
    normalizeRuntimePathForComparison(agentCwd) === normalizeRuntimePathForComparison(launchPath)
  )
}
