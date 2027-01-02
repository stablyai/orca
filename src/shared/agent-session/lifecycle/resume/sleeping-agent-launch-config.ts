export type SleepingAgentLaunchConfig = {
  agentCommand?: string
  agentArgs: string
  agentEnv: Record<string, string>
  ompResumeFilePath?: string
  /** The launch's chosen model flags, which a plain resume leaves out; a pane's own restart puts them back. */
  launchModelArgs?: string
  /** `agentCommand` as the launch would resume with `launchModelArgs` placed among the agent's own arguments. */
  launchModelCommand?: string
  /** `agentArgs` with the same model in the same place, so the two still match after a restart swaps them in. */
  launchModelAgentArgs?: string
  /** Claude only: the session its fork opened from; a fork nothing was sent in writes no transcript to resume (#72389). */
  forkParentSessionId?: string
}

export function buildSleepingAgentLaunchConfig(args: {
  agentCommand?: string | null
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  ompResumeFilePath?: string | null
  launchModelArgs?: string | null
  launchModelCommand?: string | null
  launchModelAgentArgs?: string | null
  forkParentSessionId?: string | null
}): SleepingAgentLaunchConfig {
  return {
    ...(args.agentCommand?.trim() ? { agentCommand: args.agentCommand } : {}),
    agentArgs: args.agentArgs ?? '',
    // Startup env may contain prompt/pane transport; persist only Orca-managed launch inputs.
    agentEnv: args.agentEnv ? { ...args.agentEnv } : {},
    ...(args.ompResumeFilePath?.trim() ? { ompResumeFilePath: args.ompResumeFilePath.trim() } : {}),
    ...(args.launchModelArgs?.trim() ? { launchModelArgs: args.launchModelArgs.trim() } : {}),
    ...(args.launchModelCommand?.trim() ? { launchModelCommand: args.launchModelCommand } : {}),
    ...(args.launchModelAgentArgs?.trim()
      ? { launchModelAgentArgs: args.launchModelAgentArgs }
      : {}),
    ...(args.forkParentSessionId?.trim()
      ? { forkParentSessionId: args.forkParentSessionId.trim() }
      : {})
  }
}

/** The recipe a pane's own restart resumes with: the resume command the launch recorded with its model already
 *  placed. A record without one, or whose command changed since, resumes without the model, as a plain resume
 *  does. Plain resumes (sleep, account moves) keep their recipe as recorded. */
export function withLaunchModelArgs(
  config: SleepingAgentLaunchConfig | undefined
): SleepingAgentLaunchConfig | undefined {
  const model = config?.launchModelArgs
  const placed = config?.launchModelCommand
  const placedArgs = config?.launchModelAgentArgs
  // Command and args are swapped together or not at all: a resume reads the launch's permission flag from one
  // and takes it out of the other.
  if (
    !config?.agentCommand ||
    !model ||
    !placed ||
    !placedArgs ||
    !insertsOnce(config.agentCommand, placed, model) ||
    !insertsOnce(config.agentArgs.trim(), placedArgs, model)
  ) {
    return config
  }
  return { ...config, agentCommand: placed, agentArgs: placedArgs }
}

/** `placed` is `command` with the model's words added in one place, and nothing else changed. */
function insertsOnce(command: string, placed: string, model: string): boolean {
  if (!command) {
    return placed === model
  }
  if (placed.length !== command.length + model.length + 1 || !placed.includes(model)) {
    return false
  }
  let prefix = 0
  while (prefix < command.length && command[prefix] === placed[prefix]) {
    prefix++
  }
  let suffix = 0
  while (suffix < command.length - prefix && command.at(-1 - suffix) === placed.at(-1 - suffix)) {
    suffix++
  }
  return prefix + suffix === command.length
}

/** A pane restart's recipe: the caller's (when the pane's own was retired by the agent's exit), else the pane's,
 *  unless another agent launched the pane: its command and env would start this one. */
export function paneRestartLaunchConfig(
  session: { agent: string; launchConfig?: SleepingAgentLaunchConfig; keepLaunchModel?: boolean },
  pane: { launchConfig: SleepingAgentLaunchConfig | null; launchAgent: string | null }
): SleepingAgentLaunchConfig | undefined {
  const paneConfig =
    pane.launchAgent && pane.launchAgent !== session.agent ? null : pane.launchConfig
  const config = session.launchConfig ?? paneConfig ?? undefined
  return session.keepLaunchModel ? withLaunchModelArgs(config) : config
}
