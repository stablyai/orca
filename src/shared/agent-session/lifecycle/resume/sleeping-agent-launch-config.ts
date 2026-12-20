import { parseShellArgs } from '../../../shell-args'

export type SleepingAgentLaunchConfig = {
  agentCommand?: string
  agentArgs: string
  agentEnv: Record<string, string>
  ompResumeFilePath?: string
  /** The launch's chosen model flags, which a plain resume leaves out; a pane's own restart puts them back. */
  launchModelArgs?: string
  /** Recorded with `launchModelArgs`: `agentCommand` up to the agent's own arguments, so the model goes among them
   *  and never before a wrapper's words (`env '--' codex`). */
  agentCommandHead?: string
  /** Claude only: the session its fork opened from; a fork nothing was sent in writes no transcript to resume (#72389). */
  forkParentSessionId?: string
}

export function buildSleepingAgentLaunchConfig(args: {
  agentCommand?: string | null
  agentArgs?: string | null
  agentEnv?: Record<string, string> | null
  ompResumeFilePath?: string | null
  launchModelArgs?: string | null
  agentCommandHead?: string | null
  forkParentSessionId?: string | null
}): SleepingAgentLaunchConfig {
  return {
    ...(args.agentCommand?.trim() ? { agentCommand: args.agentCommand } : {}),
    agentArgs: args.agentArgs ?? '',
    // Startup env may contain prompt/pane transport; persist only Orca-managed launch inputs.
    agentEnv: args.agentEnv ? { ...args.agentEnv } : {},
    ...(args.ompResumeFilePath?.trim() ? { ompResumeFilePath: args.ompResumeFilePath.trim() } : {}),
    ...(args.launchModelArgs?.trim() ? { launchModelArgs: args.launchModelArgs.trim() } : {}),
    ...(args.agentCommandHead?.trim() ? { agentCommandHead: args.agentCommandHead } : {}),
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
  const { agentCommand, agentArgs } = config
  const placedArgs = agentArgs ? beforeTerminator(agentArgs, model) : model
  if (!agentCommand) {
    return { ...config, agentArgs: placedArgs }
  }
  // The agent's own arguments start after the head the launch recorded; before them is the user's command.
  const recordedHead = config.agentCommandHead
  if (recordedHead && agentCommand.startsWith(`${recordedHead} `)) {
    const placed = beforeTerminator(agentCommand.slice(recordedHead.length + 1), model)
    return { ...config, agentCommand: `${recordedHead} ${placed}`, agentArgs: placedArgs }
  }
  // An older record: the recorded args, when there are any, mark the same start (`env '--' codex`).
  if (agentArgs && agentCommand.endsWith(` ${agentArgs}`)) {
    const head = agentCommand.slice(0, -agentArgs.length)
    return { ...config, agentCommand: `${head}${placedArgs}`, agentArgs: placedArgs }
  }
  // Without recorded args a quoted `--` may be the wrapper's or the agent's: the model is left out, as a plain
  // resume does, rather than put where it breaks the launch. A bare `--` is never the agent's.
  if (terminatorIndex(agentCommand, terminatorFor(model)) !== -1) {
    return config
  }
  return { ...config, agentCommand: `${agentCommand} ${model}`, agentArgs: placedArgs }
}

/** The model was quoted by the same shell as the recorded `--`: cmd writes `"--"`, POSIX shells and PowerShell `'--'`. */
function terminatorFor(model: string): string {
  return model.startsWith('"') ? '"--"' : "'--'"
}

/** Options go before the agent's recorded `--`, after which it reads every word as a positional. */
function beforeTerminator(command: string, option: string): string {
  const at = terminatorIndex(command, terminatorFor(option))
  return at === -1
    ? `${command} ${option}`
    : `${command.slice(0, at)}${option} ${command.slice(at)}`
}

/** Where the first `terminator` word starts, the quoted form Orca records an agent's `--` in; -1 when there is
 *  none. A bare `--` is a wrapper's own (`env -- codex`), before the agent's arguments. */
function terminatorIndex(command: string, terminator: string): number {
  let start = -1
  let quote: '"' | "'" | null = null
  for (let i = 0; i <= command.length; i++) {
    const ch = command[i]
    if (ch === '\\' && quote !== "'" && i + 1 < command.length) {
      // A POSIX escape, as in `'it'\''s'` or `"x\" y"`: the next character opens or closes no quote.
      start = start === -1 ? i : start
      i++
      continue
    }
    if (quote) {
      if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === undefined || ch === ' ') {
      if (start !== -1 && command.slice(start, i) === terminator) {
        return start
      }
      start = -1
      continue
    }
    start = start === -1 ? i : start
    // cmd reads a single quote as a plain character.
    if (ch === '"' || (ch === "'" && terminator !== '"--"')) {
      quote = ch
    }
  }
  return -1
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
