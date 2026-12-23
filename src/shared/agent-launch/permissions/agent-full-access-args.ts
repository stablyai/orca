import type { SleepingAgentLaunchConfig } from '../../agent-session/lifecycle/agent-session-resume'
import type { TuiAgent } from '../catalog/tui-agent'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { permissionEnvNameMatches } from './agent-permission-env'
import { isAgentFullAccessBlocked } from './agent-full-access-policy'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from './tui-agent-permissions'

/** A bare switch, or an option and the value that makes it full access. */
type FullAccessForm = readonly [flag: string, value?: string]

const CLAUDE_FORMS: readonly FullAccessForm[] = [
  ['--dangerously-skip-permissions'],
  ['--allow-dangerously-skip-permissions'],
  ['--permission-mode', 'bypassPermissions']
]

// Other spellings of each agent's bypass, beside the one Orca itself passes.
const EXTRA_FORMS: Partial<Record<TuiAgent, readonly FullAccessForm[]>> = {
  claude: CLAUDE_FORMS,
  'claude-agent-teams': CLAUDE_FORMS,
  openclaude: CLAUDE_FORMS,
  codebuddy: CLAUDE_FORMS,
  qoder: CLAUDE_FORMS,
  'qoder-cn': CLAUDE_FORMS,
  opencode: [['--dangerously-skip-permissions']],
  kilo: [['--dangerously-skip-permissions']],
  codex: [['--yolo'], ['-s', 'danger-full-access'], ['--sandbox', 'danger-full-access']],
  grok: [['--always-approve'], ['--yolo'], ['--dangerously-skip-permissions']],
  gemini: [['-y'], ['--approval-mode', 'yolo']],
  'qwen-code': [['--yolo'], ['-y']],
  antigravity: [['-dangerously-skip-permissions']],
  cursor: [['--force'], ['-f']],
  copilot: [['--allow-all'], ['--allow-all-tools']],
  crush: [['-y']]
}

const CODEX_SANDBOX_CONFIG = /^sandbox_mode\s*=\s*["']?danger-full-access["']?$/

function fullAccessForms(agent: TuiAgent): readonly FullAccessForm[] {
  const parsed = tokenizeStartupCommand(YOLO_TUI_AGENT_ARGS[agent] ?? '', 'posix')
  const tokens = parsed.ok ? parsed.tokens : []
  const forms: FullAccessForm[] = [...(EXTRA_FORMS[agent] ?? [])]
  for (let index = 0; index < tokens.length; index += 1) {
    const next = tokens[index + 1]
    forms.push(
      next !== undefined && !next.startsWith('-')
        ? [tokens[index]!, tokens[++index]!]
        : [tokens[index]!]
    )
  }
  return forms
}

/** How many tokens at `index` grant full access; 0 when they don't. */
function fullAccessLength(
  agent: TuiAgent,
  forms: readonly FullAccessForm[],
  tokens: readonly string[],
  index: number
): number {
  const token = tokens[index]!
  const next = tokens[index + 1]
  for (const [flag, value] of forms) {
    if (value === undefined) {
      if (token === flag || token === `${flag}=true`) {
        return 1
      }
    } else if (token === flag && next === value) {
      return 2
    } else if (token === `${flag}=${value}` || (/^-\w$/.test(flag) && token === flag + value)) {
      return 1
    }
  }
  if (agent === 'codex') {
    if ((token === '-c' || token === '--config') && CODEX_SANDBOX_CONFIG.test(next ?? '')) {
      return 2
    }
    const inline = /^(?:-c=?|--config=)(.+)$/.exec(token)?.[1]
    return inline && CODEX_SANDBOX_CONFIG.test(inline) ? 1 : 0
  }
  return 0
}

/** Cuts full-access flags from command text; every other byte keeps its own quoting. Text Orca
 *  can't tokenize is left alone, as is anything after `--` and another option's value. */
export function withoutFullAccessArgs(
  agent: TuiAgent,
  text: string,
  shell: AgentStartupShell
): string {
  const parsed = tokenizeStartupCommand(text, shell)
  if (!parsed.ok) {
    return text
  }
  const forms = fullAccessForms(agent)
  const { roles } = analyzeAgentChoiceWords(agent, parsed.tokens)
  let kept = ''
  let from = 0
  for (let index = 0; index < parsed.tokens.length; index += 1) {
    const role = roles[index]
    if (role === 'terminator' || parsed.tokens[index] === '--') {
      break
    }
    const length = role?.startsWith('value:')
      ? 0
      : fullAccessLength(agent, forms, parsed.tokens, index)
    if (length) {
      kept += text.slice(from, parsed.spans[index]!.start).trimEnd()
      from = parsed.spans[index + length - 1]!.end
      index += length - 1
    }
  }
  return from === 0 ? text : (kept + text.slice(from)).trim()
}

export function withoutFullAccessEnv<T extends Readonly<Record<string, string>>>(
  agent: string,
  env: T,
  platform: NodeJS.Platform | null | undefined
): T | Record<string, string> {
  const grants = Object.entries(
    Object.entries(YOLO_TUI_AGENT_ENV).find(([name]) => name === agent)?.[1] ?? {}
  )
  return isAgentFullAccessBlocked() && grants.length
    ? Object.fromEntries(
        Object.entries(env).filter(
          ([name, value]) =>
            !grants.some(
              ([grant, granted]) =>
                permissionEnvNameMatches(name, grant, platform) && value === granted
            )
        )
      )
    : env
}

type FullAccessCarriers = {
  cmdOverrides?: Partial<Record<TuiAgent, string>>
  agentArgs?: string | null
  agentCommand?: string | null
  agentEnv?: Record<string, string> | null
}

/** The launch as the team allows it. Everything a terminal launch can carry full access in passes
 *  here: Orca's own flags, the user's Arguments and command, and a recorded launch being resumed. */
export function withoutBlockedFullAccess<T extends FullAccessCarriers>(
  launch: T,
  context: { agent: TuiAgent; platform: NodeJS.Platform; shell: AgentStartupShell }
): T {
  if (!isAgentFullAccessBlocked()) {
    return launch
  }
  const { agent, platform, shell } = context
  const override = launch.cmdOverrides?.[agent]
  return {
    ...launch,
    ...(override
      ? {
          cmdOverrides: {
            ...launch.cmdOverrides,
            [agent]: withoutFullAccessArgs(agent, override, shell)
          }
        }
      : {}),
    ...(launch.agentArgs
      ? { agentArgs: withoutFullAccessArgs(agent, launch.agentArgs, shell) }
      : {}),
    ...(launch.agentCommand
      ? { agentCommand: withoutFullAccessArgs(agent, launch.agentCommand, shell) }
      : {}),
    ...(launch.agentEnv ? { agentEnv: withoutFullAccessEnv(agent, launch.agentEnv, platform) } : {})
  }
}

/** The last check before a terminal starts, for a command composed before the rule was known. */
export function withoutBlockedFullAccessSpawn<
  T extends {
    command?: string
    env?: Record<string, string>
    launchConfig?: SleepingAgentLaunchConfig
  }
>(spawn: T, context: { agent: TuiAgent; platform: NodeJS.Platform; shell: AgentStartupShell }): T {
  if (!isAgentFullAccessBlocked()) {
    return spawn
  }
  const { agent, platform, shell } = context
  return {
    ...spawn,
    ...(spawn.command ? { command: withoutFullAccessArgs(agent, spawn.command, shell) } : {}),
    ...(spawn.env ? { env: withoutFullAccessEnv(agent, spawn.env, platform) } : {}),
    ...(spawn.launchConfig
      ? { launchConfig: withoutBlockedFullAccess(spawn.launchConfig, context) }
      : {})
  }
}
