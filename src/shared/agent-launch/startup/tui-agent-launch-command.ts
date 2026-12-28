import { uniqueSourceArgValue } from '../choices/agent-choice-args'
import { findOptionOccurrence } from '../../cli/command-option-occurrence'
import { getAgentResumeLaunchModelArgs } from './agent-resume-argv'
import {
  removeOverriddenAgentSessionArgs,
  resolveAgentSessionOptionLaunch,
  type AgentLaunchOptionInputs
} from '../../agent-session/options/launch/agent-session-option-launch'
import {
  isAntigravityDashLeveledModel,
  removeAntigravityEffortArgs
} from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { resolveAgentChoiceLayers, yieldAgentChoicesToArgs } from '../choices/agent-choice-layers'
import { resolveTuiAgentLaunchRawArgs } from '../choices/tui-agent-launch-defaults'
import {
  hasExtraAgentArgs,
  parseExtraAgentArgs,
  mergeParsedExtraAgentArgs
} from './automation-extra-agent-args'
import type { AgentLaunchProfileSettings } from '../choices/tui-agent-launch-defaults'
import { readLaunchPermissionChoice } from '../permissions/tui-agent-permission-choice'
import type { SessionOptionValue } from '../../native-chat/input/native-chat-session-options'
import {
  insertBeforeAgentArgTerminator,
  removeAgentArgOption
} from '../../agent-session/options/launch/agent-session-option-agent-args'
import { getTuiAgentLaunchCommand, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from './tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'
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

function isCodexExecutable(token: string | undefined): boolean {
  const basename = token?.split(/[\\/]/).pop()?.toLowerCase()
  return basename !== undefined && /^codex(?:\.(?:exe|cmd|bat|ps1))?$/.test(basename)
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

export function resolveAgentLaunchCommand(
  args: AgentLaunchOptionInputs & {
    agent: TuiAgent
    cmdOverrides: Partial<Record<TuiAgent, string>>
    platform: NodeJS.Platform
    shell: AgentStartupShell
    agentArgs?: string | null
    isRemote?: boolean
    /** Launch-only, like session options: a resumed session must not inherit it. */
    suppressStartupUpdatePrompt?: boolean
    /** Launch-only: disable agy's Agent View on Start so post-start prompts land in the composer. */
    suppressAntigravityAgentView?: boolean
    /** OS that runs the agent when `platform` only picks quoting; null when unreported. */
    agentHostPlatform?: NodeJS.Platform | null
  }
): ResolvedAgentLaunchCommand {
  const override = args.cmdOverrides[args.agent]
  const command =
    override ||
    getTuiAgentLaunchCommand(TUI_AGENT_CONFIG[args.agent], args.platform, {
      isRemote: args.isRemote
    })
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
  const trailingTokens = args.agentArgs?.trim()
    ? tokenizeStartupCommand(args.agentArgs.trim(), args.shell)
    : { ok: true as const, tokens: [], spans: [] }
  if (!trailingTokens.ok) {
    return { ok: false, error: `CLI arguments are invalid: ${trailingTokens.error}` }
  }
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
    effortContext,
    args.listedEfforts
  )
  const clearsKiroEffort =
    args.agent === 'kiro' &&
    args.sessionOptionsOverrideAgentArgs &&
    !args.preserveKiroEffort &&
    resolvedOptions.appliedValues.model !== undefined &&
    resolvedOptions.appliedValues.effort === undefined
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
      effortContext,
      args.listedEfforts
    )
    // A Kiro model pick clears saved effort, but the command head cannot be rewritten.
    if (
      (clearsKiroEffort && findOptionOccurrence(overrideTokens.tokens, ['--effort'], true)) ||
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
  const remaining = args.sessionOptionsOverrideAgentArgs
    ? removeOverriddenAgentSessionArgs(args.agent, resolvedOptions.appliedValues, rawTokens)
    : rawTokens
  const keptTokens = clearsKiroEffort
    ? removeAgentArgOption(args.agent, remaining, ['--effort'])
    : remaining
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
    ...(args.suppressStartupUpdatePrompt && STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV[args.agent]
      ? { startupEnv: STARTUP_UPDATE_PROMPT_SUPPRESSION_ENV[args.agent] }
      : {})
  }
}

/** Resolve authored defaults against the original raw text before compiling either into argv. */
export function terminalSessionOptionInputs(args: {
  agent: TuiAgent
  settings?: AgentLaunchProfileSettings | null
  sessionOptions: Readonly<Record<string, SessionOptionValue>> | undefined
  yieldToAgentArgs?: boolean
  agentArgs: string | null | undefined
  shell: AgentStartupShell
  command?: string
  extraAgentArgs?: string
}): {
  agentArgs?: string | null
  sessionOptions?: Record<string, SessionOptionValue>
  sessionOptionsOverrideAgentArgs?: true
  preserveKiroEffort?: true
} {
  const permission = readLaunchPermissionChoice(args.sessionOptions)
  let raw =
    args.agentArgs === undefined
      ? resolveTuiAgentLaunchRawArgs(
          args.agent,
          args.settings,
          permission ? 'own' : undefined,
          args.shell
        )
      : args.agentArgs
  const extras = hasExtraAgentArgs(args.extraAgentArgs)
    ? parseExtraAgentArgs({ agent: args.agent, extraAgentArgs: args.extraAgentArgs })
    : undefined
  if (extras && !extras.ok) {
    throw new Error(extras.error)
  }
  if (extras?.ok) {
    const merged = mergeParsedExtraAgentArgs({
      agent: args.agent,
      defaultArgs: raw,
      extras,
      shell: args.shell
    })
    if (!merged.ok) {
      throw new Error(merged.error)
    }
    raw = merged.agentArgs
  }
  const authored = args.settings?.agentLaunchChoices?.[args.agent]
  let defaultValues: Record<string, string> = {
    ...authored?.options,
    ...(authored?.model ? { model: authored.model } : {})
  }
  if (Object.keys(defaultValues).length) {
    const command = tokenizeStartupCommand(args.command ?? '', args.shell)
    defaultValues = yieldAgentChoicesToArgs(args.agent, defaultValues, [
      ...(command.ok ? command.tokens : []),
      ...(extras?.ok ? extras.tokens : [])
    ])
  }
  const { model: defaultModel, ...defaultOptions } = defaultValues
  const overridesKiroModel =
    args.agent === 'kiro' && args.sessionOptions?.model && !args.yieldToAgentArgs
  if (overridesKiroModel) {
    delete defaultOptions.effort
  }
  const choices = resolveAgentChoiceLayers({
    agent: args.agent,
    defaults: { ...(defaultModel ? { model: defaultModel } : {}), options: defaultOptions },
    action: args.sessionOptions
      ? {
          ...(typeof args.sessionOptions.model === 'string'
            ? { model: args.sessionOptions.model }
            : {}),
          options: Object.fromEntries(
            Object.entries(args.sessionOptions)
              .filter(([id]) => !['model', 'mode', 'permissionMode'].includes(id))
              .map(([id, value]) => [id, String(value)])
          ),
          ...(permission ? { permissionMode: permission } : {})
        }
      : undefined,
    argumentOwner: args.agentArgs === undefined ? 'defaults' : 'launch',
    userArgs: raw,
    launchPreferencesYieldToAgentArgs: args.yieldToAgentArgs,
    shell: args.shell
  })
  const sessionOptions = {
    ...choices.options,
    ...(choices.model ? { model: choices.model } : {}),
    ...(choices.permissionMode ? { permissionMode: choices.permissionMode } : {})
  }
  // A requested `-<level>` id keeps its level over default args it does not yield to (#66043).
  if (
    raw &&
    args.agentArgs === undefined &&
    !args.yieldToAgentArgs &&
    isAntigravityDashLeveledModel(args.agent, args.sessionOptions?.model) &&
    !extras?.kinds.has('effort')
  ) {
    raw = removeAntigravityEffortArgs(raw, args.shell)
  }
  return {
    agentArgs: raw,
    ...(args.agent === 'kiro' && choices.model && !overridesKiroModel
      ? { preserveKiroEffort: true as const }
      : {}),
    ...(Object.keys(sessionOptions).length > 0
      ? { sessionOptions, sessionOptionsOverrideAgentArgs: true as const }
      : {})
  }
}
