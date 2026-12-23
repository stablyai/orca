import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { tokenizeStartupCommand } from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveCopilotUserLaunchArgs } from '../../../../../../../copilot/copilot-acp-user-launch-args'
import { structuredAgentConfiguredArgs } from '../../../../../../../native-chat/agent-launch/structured-agent-configured-args'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

/** Flags `--model` and `--effort` replace, so a terminal launch may leave the saved ones out. */
const REPLACED_BY_LAUNCH_PREFERENCES = new Set(['--model', '--effort', '--reasoning-effort'])

/** Flag names only: values can hold secrets. A dash-led token that isn't plainly a flag may be a value. */
export function savedArgumentNames(tokens: readonly string[]): string[] {
  const end = tokens.indexOf('--')
  return (end === -1 ? tokens : tokens.slice(0, end))
    .filter((token) => token.startsWith('-') && token !== '-')
    .map((token) => /^(--[a-z]+(?:-[a-z]+)*|-[a-zA-Z])(?:=|$)/.exec(token)?.[1] ?? '(redacted)')
}

/** Saved flags a terminal launch kept; undefined when its recorded arguments can't account for one. */
export function terminalSavedArguments(
  saved: readonly string[],
  launchedArgs: string
): string[] | undefined {
  const launched = tokenizeStartupCommand(launchedArgs, 'posix')
  if (!launched.ok) {
    return undefined
  }
  const names = savedArgumentNames(saved)
  const kept = new Set(savedArgumentNames(launched.tokens))
  return names.every((name) => kept.has(name) || REPLACED_BY_LAUNCH_PREFERENCES.has(name))
    ? names.filter((name) => kept.has(name))
    : undefined
}

/** The saved Copilot Arguments this launch passed on; empty when none, undefined when unknown. */
export function appliedSavedArguments(args: {
  runtime: OrcaRuntimeService
  agent: TuiAgent | undefined
  chat: boolean
  terminal: Pick<RuntimeTerminalCreate, 'launchConfig'> | undefined
}): string[] | undefined {
  if (args.agent !== 'copilot' || (!args.chat && !args.terminal?.launchConfig)) {
    return undefined
  }
  try {
    // What the chat's own launch reads and filters.
    const saved = structuredAgentConfiguredArgs(
      args.agent,
      args.runtime.requireStore().getSettings()
    )
    return args.chat
      ? savedArgumentNames(resolveCopilotUserLaunchArgs(saved))
      : terminalSavedArguments(saved, args.terminal?.launchConfig?.agentArgs ?? '')
  } catch {
    // Arguments the launch itself refuses; its own error reports them.
    return undefined
  }
}
