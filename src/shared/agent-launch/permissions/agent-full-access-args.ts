import type { TuiAgent } from '../catalog/tui-agent'
import { getTuiAgentDetectCommands, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { findAgentExecutableIndex, isAgentExecutableToken } from '../startup/agent-executable-args'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../startup/tui-agent-startup-shell'
import { agentPermissionArgs } from './tui-agent-permission-choice'
import { analyzeAgentChoiceWords } from './agent-permission-args'
import { permissionEnvNameMatches } from './agent-permission-env'
import {
  EXTRA_FULL_ACCESS_FORMS,
  foldQoderWord,
  type FullAccessForm
} from './agent-full-access-flags'
import { isAgentFullAccessBlocked } from './agent-full-access-policy'
import { YOLO_TUI_AGENT_ARGS, YOLO_TUI_AGENT_ENV } from './tui-agent-permissions'

// OpenCode 2 reads all of these as true.
const TRUE_SWITCH_VALUE = /^(?:true|yes|on|1|y)$/
const CODEX_SANDBOX_CONFIG = /^sandbox_mode\s*=\s*["']?danger-full-access["']?$/

function fullAccessForms(agent: TuiAgent): readonly FullAccessForm[] {
  const parsed = tokenizeStartupCommand(YOLO_TUI_AGENT_ARGS[agent] ?? '', 'posix')
  const tokens = parsed.ok ? parsed.tokens : []
  const forms: FullAccessForm[] = [...(EXTRA_FULL_ACCESS_FORMS[agent] ?? [])]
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
      if (
        token === flag ||
        (token.startsWith(`${flag}=`) && TRUE_SWITCH_VALUE.test(token.slice(flag.length + 1)))
      ) {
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

function agentExecutableIndex(
  agent: TuiAgent,
  tokens: readonly string[],
  shell: AgentStartupShell
): number {
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  return findAgentExecutableIndex(tokens, shell, (token) => isAgentExecutableToken(token, names))
}

/** Cuts full-access flags from the agent's arguments; every other byte keeps its own quoting. Text
 *  Orca can't tokenize is left alone, as is anything after `--` and another option's value. */
export function withoutFullAccessArgs(
  agent: TuiAgent,
  text: string,
  shell: AgentStartupShell
): string {
  const parsed = tokenizeStartupCommand(text, shell)
  return parsed.ok
    ? cutText(text, parsed.spans, fullAccessRanges(agent, parsed.tokens, 0, true))
    : text
}

/** The same for a whole command. A wrapper's own `--` (`mise exec -- claude`) ends nothing, and
 *  behind a wrapper Orca can't see through, no `--` is trusted to end the agent's options. */
export function withoutFullAccessCommand(
  agent: TuiAgent,
  command: string,
  shell: AgentStartupShell
): string {
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return command
  }
  const executable = agentExecutableIndex(agent, parsed.tokens, shell)
  const words = fullAccessRanges(agent, parsed.tokens, executable + 1, executable !== -1)
  const variables = fullAccessAssignments(agent, parsed.tokens, executable)
  const allowed = cutText(command, parsed.spans, [...variables, ...words])
  return agent === 'codex' ? withCodexResumePermission(allowed, shell) : allowed
}

/** Which tokens a cut removes: from the first, up to but not including the second. */
type TokenRange = readonly [start: number, end: number]

function fullAccessRanges(
  agent: TuiAgent,
  all: readonly string[],
  first: number,
  endsAtTerminator: boolean
): TokenRange[] {
  const forms = fullAccessForms(agent)
  const tokens = all.slice(first)
  const { roles } = analyzeAgentChoiceWords(agent, tokens)
  const compared = agent === 'qoder' || agent === 'qoder-cn' ? tokens.map(foldQoderWord) : tokens
  const ranges: TokenRange[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    // A `--` that is another option's value ends nothing.
    if (roles[index]?.startsWith('value:')) {
      continue
    }
    if (endsAtTerminator && tokens[index] === '--') {
      break
    }
    const length = fullAccessLength(agent, forms, compared, index)
    if (length) {
      ranges.push([first + index, first + index + length])
      index += length - 1
    }
  }
  return ranges
}

/** `GOOSE_MODE=auto goose`: the variable that grants full access, set on the command itself. */
function fullAccessAssignments(
  agent: TuiAgent,
  tokens: readonly string[],
  executable: number
): TokenRange[] {
  const grants = Object.entries(YOLO_TUI_AGENT_ENV[agent] ?? {}).map(
    ([name, value]) => `${name}=${value}`
  )
  const before = executable === -1 ? tokens : tokens.slice(0, executable)
  return before.flatMap((token, index) => (grants.includes(token) ? [[index, index + 1]] : []))
}

function cutText(
  text: string,
  spans: readonly { start: number; end: number }[],
  ranges: readonly TokenRange[]
): string {
  let kept = ''
  let from = 0
  for (const [start, end] of ranges) {
    kept += text.slice(from, spans[start]!.start).trimEnd()
    from = spans[end - 1]!.end
  }
  return from === 0 ? text : (kept + text.slice(from)).trim()
}

/** For a launch Orca runs from separate words: the agent's arguments, or, given `program`, the ones
 *  after the program its Command setting names. */
export function withoutBlockedFullAccessWords(
  agent: TuiAgent,
  words: string[],
  program?: string
): string[] {
  if (!isAgentFullAccessBlocked()) {
    return words
  }
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const direct = program === undefined || isAgentExecutableToken(program, names)
  // `my-agent --add-dir claude`: an option's value is no program, whatever its name.
  const { roles } = analyzeAgentChoiceWords(agent, words)
  const programs = direct
    ? []
    : words.flatMap((word, index) =>
        isAgentExecutableToken(word, names) && !roles[index]?.startsWith('value:') ? [index] : []
      )
  const executable = programs[0] ?? -1
  // `env -u claude -- claude`: the name twice, so no telling whose `--` it is; trust none.
  const ranges = [
    ...(direct ? [] : fullAccessAssignments(agent, words, executable)),
    ...fullAccessRanges(agent, words, executable + 1, direct || programs.length === 1)
  ]
  return words.filter((_, index) => !ranges.some(([start, end]) => index >= start && index < end))
}

const CODEX_SANDBOX_FLAG = /^(?:-s|--sandbox(?:=|$)|--approve-for-me$|--full-auto$)/
const CODEX_NAMES_SANDBOX_CONFIG = /^\s*(?:sandbox_mode|default_permissions)\s*=/
// Codex reads the value as TOML, which has more spellings of full access than Orca can list.
const CODEX_LIMITED_SANDBOX_CONFIG =
  /^\s*sandbox_mode\s*=\s*(["']?)(?:read-only|workspace-write)\1\s*$/
const CODEX_NAMES_APPROVAL = /^(?:-a|--ask-for-approval(?:=|$)|approval_policy\s*=)/
const CODEX_ATTACHED_CONFIG_FLAG = /^(?:-c=?|--config=)(?=\s*\w)/

/** Codex restores a thread's saved full access unless the launch names a permission, so a resume
 *  that names none asks. */
function withCodexResumePermission(command: string, shell: AgentStartupShell): string {
  const parsed = tokenizeStartupCommand(command, shell)
  if (!parsed.ok) {
    return command
  }
  const executable = agentExecutableIndex('codex', parsed.tokens, shell)
  const all = parsed.tokens.slice(executable + 1)
  const { roles } = analyzeAgentChoiceWords('codex', all)
  // Another option's value names no permission; a `-c` one may.
  const isWord = (index: number): boolean =>
    !roles[index]?.startsWith('value:') || /^value:(?:-c|--config)$/.test(roles[index]!)
  const ends = (from: number): number => {
    const at = all.findIndex((arg, index) => index >= from && arg === '--' && isWord(index))
    return at === -1 ? all.length : at
  }
  const subcommand = all.findIndex(
    (arg, index) => (arg === 'resume' || arg === 'fork') && isWord(index)
  )
  // After `--` is prompt text. One ahead of the subcommand may be a wrapper's own.
  if (subcommand === -1 || (executable !== -1 && ends(0) < subcommand)) {
    return command
  }
  const end = ends(subcommand)
  // `--config=key=value` and `-ckey=value` name a key as `-c key=value` does.
  const args = all
    .filter((_, index) => index < end && isWord(index))
    .map((arg) => arg.replace(CODEX_ATTACHED_CONFIG_FLAG, ''))
  const sandboxConfig = args.filter((arg) => CODEX_NAMES_SANDBOX_CONFIG.test(arg))
  if (
    args.some((arg) => CODEX_SANDBOX_FLAG.test(arg)) ||
    (sandboxConfig.length > 0 &&
      sandboxConfig.every((arg) => CODEX_LIMITED_SANDBOX_CONFIG.test(arg)))
  ) {
    return command
  }
  // Codex refuses a repeated `-a`, so a launch that names only that gets just the sandbox.
  const added = args.some((arg) => CODEX_NAMES_APPROVAL.test(arg))
    ? ['-s', 'read-only']
    : agentPermissionArgs('codex', 'ask').split(' ')
  const quoted = added.map((arg) => quoteStartupArg(arg, shell)).join(' ')
  // Behind a wrapper Orca can't see through (`npx @openai/codex`), only the subcommand is a safe mark.
  const at = executable === -1 ? parsed.spans[subcommand]!.start : parsed.spans[executable]!.end + 1
  return `${command.slice(0, at)}${quoted} ${command.slice(at)}`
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

/** The variables a terminal must not inherit from Orca's own environment under the rule. One set to
 *  something else there is the user's own choice and stays. */
export function blockedInheritedFullAccessEnv(
  agent: TuiAgent,
  inherited: Readonly<Record<string, string | undefined>>
): string[] {
  return isAgentFullAccessBlocked()
    ? Object.entries(YOLO_TUI_AGENT_ENV[agent] ?? {}).flatMap(([name, value]) =>
        inherited[name] === undefined || inherited[name] === value ? [name] : []
      )
    : []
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
            [agent]: withoutFullAccessCommand(agent, override, shell)
          }
        }
      : {}),
    ...(launch.agentArgs
      ? { agentArgs: withoutFullAccessArgs(agent, launch.agentArgs, shell) }
      : {}),
    ...(launch.agentCommand
      ? { agentCommand: withoutFullAccessCommand(agent, launch.agentCommand, shell) }
      : {}),
    ...(launch.agentEnv ? { agentEnv: withoutFullAccessEnv(agent, launch.agentEnv, platform) } : {})
  }
}

/** The last check before a terminal starts, for a launch composed before the rule was known. */
export function withoutBlockedFullAccessSpawn<
  T extends { command?: string; env?: Record<string, string> }
>(spawn: T, context: { agent: TuiAgent; platform: NodeJS.Platform; shell: AgentStartupShell }): T {
  if (!isAgentFullAccessBlocked()) {
    return spawn
  }
  const { agent, platform, shell } = context
  return {
    ...spawn,
    ...(spawn.command ? { command: withoutFullAccessCommand(agent, spawn.command, shell) } : {}),
    ...(spawn.env ? { env: withoutFullAccessEnv(agent, spawn.env, platform) } : {})
  }
}
