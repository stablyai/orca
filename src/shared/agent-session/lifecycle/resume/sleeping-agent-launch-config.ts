import { parseShellArgs } from '../../../shell-args'

export type SleepingAgentLaunchConfig = {
  agentCommand?: string
  agentArgs: string
  agentEnv: Record<string, string>
  ompResumeFilePath?: string
  /** The launch's chosen model flags, which a plain resume leaves out; a pane's own restart puts them back. */
  launchModelArgs?: string
  /** Claude only: the session its fork opened from; a fork nothing was sent in writes no transcript to resume (#72389). */
  forkParentSessionId?: string
}

export function buildSleepingAgentLaunchConfig(args: {
  agentCommand?: string | null
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  ompResumeFilePath?: string | null
  launchModelArgs?: string | null
  forkParentSessionId?: string | null
}): SleepingAgentLaunchConfig {
  return {
    ...(args.agentCommand?.trim() ? { agentCommand: args.agentCommand } : {}),
    agentArgs: args.agentArgs ?? '',
    // Startup env may contain prompt/pane transport; persist only Orca-managed launch inputs.
    agentEnv: args.agentEnv ? { ...args.agentEnv } : {},
    ...(args.ompResumeFilePath?.trim() ? { ompResumeFilePath: args.ompResumeFilePath.trim() } : {}),
    ...(args.launchModelArgs?.trim() ? { launchModelArgs: args.launchModelArgs.trim() } : {}),
    ...(args.forkParentSessionId?.trim()
      ? { forkParentSessionId: args.forkParentSessionId.trim() }
      : {})
  }
}

/** An actual `-m`/`--model` option word; a quoted value that merely contains one (an env override) is not. */
function namesModel(command: string): boolean {
  return parseShellArgs(command).some(
    (word) => word === '-m' || word === '--model' || word.startsWith('--model=')
  )
}

/** The recipe a pane's own restart resumes with: the launch's model is put back unless the recorded command
 *  already names one. Plain resumes (sleep, account moves) keep their recipe as recorded. */
export function withLaunchModelArgs(
  config: SleepingAgentLaunchConfig | undefined
): SleepingAgentLaunchConfig | undefined {
  const model = config?.launchModelArgs
  if (!config || !model || namesModel(config.agentCommand ?? config.agentArgs)) {
    return config
  }
  return {
    ...config,
    ...(config.agentCommand ? { agentCommand: `${config.agentCommand} ${model}` } : {}),
    agentArgs: config.agentArgs ? `${config.agentArgs} ${model}` : model
  }
}

/** A pane restart's recipe: the caller's (when the pane's own was retired by the agent's exit), else the pane's. */
export function paneRestartLaunchConfig(
  session: { launchConfig?: SleepingAgentLaunchConfig; keepLaunchModel?: boolean },
  paneConfig: SleepingAgentLaunchConfig | null
): SleepingAgentLaunchConfig | undefined {
  const config = session.launchConfig ?? paneConfig ?? undefined
  return session.keepLaunchModel ? withLaunchModelArgs(config) : config
}
