import { uniqueSourceArgValue } from '../choices/agent-choice-args'
import { getAgentResumeLaunchModelArgs } from './agent-resume-argv'
import { isAntigravityDashLeveledModel } from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import {
  removeOverriddenAgentSessionArgs,
  resolveAgentSessionOptionLaunch
} from '../../agent-session/options/launch/agent-session-option-launch'
import { insertBeforeAgentArgTerminator } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { getTuiAgentLaunchCommand, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'
import { isCodexExecutable } from './codex-profile'
import { codexProfileHomeBindingEnv, withCodexProfile } from './codex-profile-command'
import {
  STARTUP_UPDATE_PROMPT_SUPPRESSION_ARGS,
  STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV
} from './agent-startup-update-prompt'
import { applyAntigravityAgentViewSuppression } from './antigravity-agent-view-args'

// Why not win32: Codex there reads console input records and needs its burst for pastes (windowsInputRecordPasteNewline).
// Elsewhere Orca's terminals bracket every paste, so the burst can only misread relayed typing (#34496).
function agentTerminalInputArgs(
  agent: TuiAgent,
  platform: NodeJS.Platform | null
): readonly string[] {
  return agent === 'codex' && platform !== null && platform !== 'win32'
    ? ['-c', 'disable_paste_burst=true']
    : []
}

/** Appends the per-launch terminal input flags to a recorded agent command. */
export function withAgentTerminalInputArgs(
  command: string,
  agent: TuiAgent,
  /** OS that runs the agent; null when the host has not reported it. */
  platform: NodeJS.Platform | null,
  shell: AgentStartupShell
): string {
  const inputArgs = agentTerminalInputArgs(agent, platform)
  const tokens = tokenizeStartupCommand(command, shell)
  // Why: only a lone Codex invocation is safe; a wrapper may not forward -c, a compound line would
  // hand it to another command, and the command may already set it or end its options with `--`.
  return inputArgs.length &&
    !/[;&|<>`$()\n]/.test(command) &&
    tokens.ok &&
    isCodexExecutable(tokens.tokens[0]) &&
    !command.includes('disable_paste_burst') &&
    !tokens.tokens.includes('--')
    ? `${command} ${inputArgs.map((arg) => quoteStartupArg(arg, shell)).join(' ')}`
    : command
}

export type ResolvedAgentLaunchCommand =
  | {
      ok: true
      command: string
      resumeLaunch: { agentCommand: string; agentArgs?: string }
      appliedSessionOptions: Record<string, SessionOptionValue>
      startupEnv?: Readonly<Record<string, string>>
    }
  | { ok: false; error: string }

export function resolveAgentLaunchCommand(args: {
  agent: TuiAgent
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell: AgentStartupShell
  agentArgs?: string | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: boolean
  isRemote?: boolean
  /** Launch-only, like session options: a resumed session must not inherit it. */
  suppressStartupUpdatePrompt?: boolean
  /** Launch-only: disable agy's Agent View on Start so post-start prompts land in the composer. */
  suppressAntigravityAgentView?: boolean
  /** OS that runs the agent when `platform` only picks quoting; null when unreported. */
  agentHostPlatform?: NodeJS.Platform | null
}): ResolvedAgentLaunchCommand {
  const override = args.cmdOverrides[args.agent]
  const trailingTokens = args.agentArgs?.trim()
    ? tokenizeStartupCommand(args.agentArgs.trim(), args.shell)
    : { ok: true as const, tokens: [], spans: [] }
  if (!trailingTokens.ok) {
    return { ok: false, error: `CLI arguments are invalid: ${trailingTokens.error}` }
  }
  const profiled = withCodexProfile(
    args,
    override ||
      getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[args.agent], args.platform, {
        isRemote: args.isRemote
      }),
    trailingTokens.tokens
  )
  if (!profiled.ok) {
    return profiled
  }
  const command = profiled.command
  const suppressionArgs = args.suppressStartupUpdatePrompt
    ? (STARTUP_UPDATE_PROMPT_SUPPRESSION_ARGS[args.agent] ?? [])
    : []
  const prefixSuppressionArgs = args.agent === 'aider' ? [] : suppressionArgs
  const launchHead = withAgentTerminalInputArgs(
    prefixSuppressionArgs.length
      ? `${command} ${prefixSuppressionArgs.map((arg) => quoteStartupArg(arg, args.shell)).join(' ')}`
      : command,
    args.agent,
    args.agentHostPlatform === undefined ? args.platform : args.agentHostPlatform,
    args.shell
  )
  const modelContext =
    args.sessionOptions && !args.sessionOptions.model && args.agentArgs
      ? uniqueSourceArgValue(args.agent, args.agentArgs, 'model')
      : undefined
  const effortContext =
    args.agentArgs && isAntigravityDashLeveledModel(args.agent, args.sessionOptions?.model)
      ? uniqueSourceArgValue(args.agent, args.agentArgs, 'effort')
      : undefined
  const resolvedOptions = resolveAgentSessionOptionLaunch(
    args.agent,
    args.sessionOptions,
    args.sessionOptionsOverrideAgentArgs ? [] : trailingTokens.tokens,
    !args.sessionOptionsOverrideAgentArgs,
    trailingTokens.tokens,
    modelContext,
    effortContext
  )
  if (override && args.sessionOptionsOverrideAgentArgs) {
    const overrideTokens = tokenizeStartupCommand(override, args.shell)
    if (!overrideTokens.ok) {
      return { ok: false, error: `Agent command override is invalid: ${overrideTokens.error}` }
    }
    const commandOverrideOptions = resolveAgentSessionOptionLaunch(
      args.agent,
      args.sessionOptions,
      overrideTokens.tokens,
      false,
      overrideTokens.tokens,
      modelContext,
      effortContext
    )
    if (
      Object.entries(resolvedOptions.appliedValues).some(
        ([key, value]) => commandOverrideOptions.appliedValues[key] !== value
      )
    ) {
      return {
        ok: false,
        error:
          'Agent command override conflicts with the requested launch preferences. Remove model, effort or permission flags from the command override.'
      }
    }
  }
  const rawTokens = trailingTokens.tokens
  const keptTokens = args.sessionOptionsOverrideAgentArgs
    ? removeOverriddenAgentSessionArgs(args.agent, resolvedOptions.appliedValues, rawTokens)
    : rawTokens
  const render = (tokens: readonly string[]): string =>
    tokens.map((token) => quoteStartupArg(token, args.shell)).join(' ')
  const withArgs = (suffix: string, head = command): string => (suffix ? `${head} ${suffix}` : head)
  const initialTokens = args.sessionOptionsOverrideAgentArgs
    ? insertBeforeAgentArgTerminator(args.agent, keptTokens, resolvedOptions.args)
    : [...resolvedOptions.args, ...keptTokens]
  // Aider's last boolean flag wins, even over configured --check-update.
  const baseLaunchTokens =
    args.agent === 'aider'
      ? insertBeforeAgentArgTerminator(args.agent, initialTokens, suppressionArgs)
      : initialTokens
  const launchTokens = applyAntigravityAgentViewSuppression(
    args.agent,
    baseLaunchTokens,
    override,
    args.shell,
    args.suppressAntigravityAgentView
  )
  // Claude resumes keep the launch model; agy also keeps its composed --effort so restart preserves effort.
  const resumeOptionArgs = [
    ...getAgentResumeLaunchModelArgs(args.agent, resolvedOptions.args),
    ...(resolvedOptions.permissionArgs ?? [])
  ]
  const resumeArgs = render(
    insertBeforeAgentArgTerminator(args.agent, keptTokens, resumeOptionArgs)
  )
  const startupEnv = {
    ...(args.suppressStartupUpdatePrompt ? STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV[args.agent] : {}),
    ...codexProfileHomeBindingEnv(args)
  }
  return {
    ok: true,
    command: withArgs(render(launchTokens), launchHead),
    resumeLaunch: {
      agentCommand: withArgs(resumeArgs),
      ...(keptTokens.length !== rawTokens.length ||
      keptTokens.some((token, index) => token !== rawTokens[index]) ||
      resolvedOptions.permissionArgs ||
      resumeOptionArgs.length > 0
        ? { agentArgs: resumeArgs }
        : {})
    },
    appliedSessionOptions: resolvedOptions.appliedValues,
    ...(Object.keys(startupEnv).length ? { startupEnv } : {})
  }
}

export { terminalSessionOptionInputs } from './tui-terminal-session-option-inputs'
