import type { RuntimeTerminalCreate } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { AgentLaunchPreferences } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { AgentModelOptionChoices } from '../../../../../../../../shared/agent-launch/choices/agent-launch-choices'
import type { SessionOptionValue } from '../../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { applyAgentCopyById } from '#shared/agent-launch/catalog/agent-copies'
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

/** Settings saves a `--model` or `--reasoning-effort` typed into Arguments as a choice, outside the text. */
function savedChoiceFlags(
  choices: AgentModelOptionChoices | undefined
): { key: 'model' | 'effort'; flag: string; value: string }[] {
  const model = choices?.model
  const effort = choices?.options?.effort
  return [
    ...(model ? [{ key: 'model' as const, flag: '--model', value: model }] : []),
    ...(effort ? [{ key: 'effort' as const, flag: '--reasoning-effort', value: effort }] : [])
  ]
}

/** Saved flags a terminal launch kept; undefined when its recorded launch can't account for one. */
export function terminalSavedArguments(args: {
  saved: readonly string[]
  choices?: AgentModelOptionChoices
  requested?: AgentLaunchPreferences
  launchedArgs: string
  launchedOptions?: Readonly<Record<string, SessionOptionValue>>
}): string[] | undefined {
  const launched = tokenizeStartupCommand(args.launchedArgs, 'posix')
  // Unrequested saved choices; the launch's own options say which of them it applied.
  const choices = savedChoiceFlags(args.choices).filter(({ key }) => !args.requested?.[key])
  if (!launched.ok || (choices.length > 0 && !args.launchedOptions)) {
    return undefined
  }
  const names = savedArgumentNames(args.saved)
  const kept = new Set(savedArgumentNames(launched.tokens))
  return names.every((name) => kept.has(name) || REPLACED_BY_LAUNCH_PREFERENCES.has(name))
    ? [
        ...names.filter((name) => kept.has(name)),
        ...choices
          .filter(({ key, value }) => args.launchedOptions?.[key] === value)
          .map(({ flag }) => flag)
      ]
    : undefined
}

/** The saved Copilot Arguments this launch passed on; empty when none, undefined when unknown. */
export function appliedSavedArguments(args: {
  runtime: OrcaRuntimeService
  agent: TuiAgent | undefined
  chat: boolean
  requested: AgentLaunchPreferences | undefined
  terminal: Pick<RuntimeTerminalCreate, 'launchConfig' | 'ptyId' | 'incarnationId'> | undefined
}): string[] | undefined {
  const { agent, terminal } = args
  if (agent !== 'copilot' || (!args.chat && !terminal?.launchConfig)) {
    return undefined
  }
  try {
    const settings = applyAgentCopyById(
      args.runtime.parts.host.requireStore().getSettings(),
      args.requested?.agentCopy
    )
    // What the chat's own launch reads and filters.
    const saved = structuredAgentConfiguredArgs(agent, settings)
    if (args.chat) {
      return savedArgumentNames(resolveCopilotUserLaunchArgs(saved))
    }
    return terminalSavedArguments({
      saved,
      choices: settings.agentLaunchChoices?.[agent],
      requested: args.requested,
      launchedArgs: terminal?.launchConfig?.agentArgs ?? '',
      launchedOptions: terminal?.ptyId
        ? args.runtime.parts.records.terminalRunFacts.readUntypedLaunchSessionOptions(
            terminal.ptyId,
            terminal.incarnationId ?? null
          )
        : undefined
    })
  } catch {
    // Arguments the launch itself refuses; its own error reports them.
    return undefined
  }
}
