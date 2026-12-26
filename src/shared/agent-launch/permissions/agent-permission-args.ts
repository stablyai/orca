import { allowedAgentPermission } from './agent-full-access-policy'
import { getAgentSessionOptionLaunchCatalog } from '../../agent-session/options/agent-session-option-catalog'
import type { AgentChoiceCliForm } from '../choices/agent-launch-choices'
import type { AgentPermissionChoice } from './tui-agent-permission-choice'
import { agentRequiredValueOptions } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { agentPermissionArgs, agentPermissionChoices } from './tui-agent-permission-choice'
import { tokenizeStartupCommand, type AgentStartupShell } from '../startup/tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'
import { ANTIGRAVITY_LAUNCH_SWITCHES } from './antigravity-launch-option-names'
import {
  CODEX_LAUNCH_SWITCHES,
  CODEX_LAUNCH_VALUE_OPTIONS,
  CODEX_VARIADIC
} from './codex-launch-option-names'
import { GROK_LAUNCH_SWITCHES, GROK_LAUNCH_VALUE_OPTIONS } from './grok-launch-option-names'
import { PI_LAUNCH_SWITCHES, PI_LAUNCH_VALUE_OPTIONS } from './pi-launch-option-names'
import { OMP_LAUNCH_SWITCHES, OMP_LAUNCH_VALUE_OPTIONS } from './omp-launch-option-names'
import {
  OPENCODE_LAUNCH_SWITCHES,
  OPENCODE_LAUNCH_VALUE_OPTIONS
} from './opencode-launch-option-names'
import {
  COPILOT_LAUNCH_SWITCHES,
  COPILOT_LAUNCH_VALUE_OPTIONS,
  COPILOT_PERMISSION_CARRIERS,
  COPILOT_VARIADIC
} from './copilot-launch-option-names'

export const CODEX_PERMISSION_CONFIG_ROOTS = [
  'approval_policy',
  'sandbox_mode',
  'approvals_reviewer',
  'sandbox_workspace_write'
] as const

const CLAUDE_PERMISSION_OPTIONS = [
  '--permission-mode',
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--permission-prompt-tool',
  '--permission-prompts',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools'
]
// Zero-operand switches from Claude's CLI help; optional-value options remain uncertain.
const CLAUDE_SWITCHES = [
  '--allow-account-switch',
  '--allow-dangerously-skip-permissions',
  '--ax-screen-reader',
  '--bg',
  '--background',
  '--bare',
  '--brief',
  '--chrome',
  '-c',
  '--continue',
  '--dangerously-skip-permissions',
  '--desktop',
  '--disable-slash-commands',
  '--exclude-dynamic-system-prompt-sections',
  '--fork-session',
  '--forward-subagent-text',
  '-h',
  '--help',
  '--ide',
  '--include-hook-events',
  '--include-partial-messages',
  '--no-chrome',
  '--no-session-persistence',
  '-p',
  '--print',
  '--replay-user-messages',
  '--restricted',
  '--safe-mode',
  '--strict-mcp-config',
  '--tmux',
  '--verbose',
  '-v',
  '--version'
]
const EXTRA_CARRIERS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: CLAUDE_PERMISSION_OPTIONS,
  'claude-agent-teams': CLAUDE_PERMISSION_OPTIONS,
  openclaude: [...CLAUDE_PERMISSION_OPTIONS, '--yolo'],
  codex: ['-a', '--ask-for-approval', '-s', '--sandbox', '--yolo', '--not-so-yolo', '--full-auto'],
  grok: ['--permission-mode', '--always-approve', '--yolo', '--dangerously-skip-permissions'],
  gemini: ['--approval-mode', '-y'],
  // Why: Cursor exits when --auto-review meets --force (or its -f, --yolo aliases).
  cursor: ['-f', '--force'],
  // Why: agy parses Go flags, accepting single-dash aliases for --mode and --dangerously-skip-permissions.
  antigravity: ['-mode', '-dangerously-skip-permissions'],
  // Why: Kimi rejects --yolo (and its aliases) combined with --auto.
  kimi: ['-y', '--yolo', '--yes', '--auto-approve'],
  // Why: Vibe exits when --smart-approve meets --approval-policy; --yolo and --auto-approve already override it.
  'mistral-vibe': ['--smart-approve', '--yolo', '--auto-approve'],
  copilot: COPILOT_PERMISSION_CARRIERS
}
const EXTRA_VALUES: Partial<Record<TuiAgent, readonly string[]>> = {
  codex: CODEX_LAUNCH_VALUE_OPTIONS,
  antigravity: ['-mode'],
  gemini: ['--approval-mode'],
  grok: GROK_LAUNCH_VALUE_OPTIONS,
  copilot: COPILOT_LAUNCH_VALUE_OPTIONS,
  pi: PI_LAUNCH_VALUE_OPTIONS,
  omp: OMP_LAUNCH_VALUE_OPTIONS,
  opencode: OPENCODE_LAUNCH_VALUE_OPTIONS
}
const EXTRA_SWITCHES: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: CLAUDE_SWITCHES,
  'claude-agent-teams': CLAUDE_SWITCHES,
  openclaude: [...CLAUDE_SWITCHES, '--yolo'],
  codex: CODEX_LAUNCH_SWITCHES,
  grok: GROK_LAUNCH_SWITCHES,
  copilot: COPILOT_LAUNCH_SWITCHES,
  antigravity: ANTIGRAVITY_LAUNCH_SWITCHES,
  pi: PI_LAUNCH_SWITCHES,
  omp: OMP_LAUNCH_SWITCHES,
  opencode: OPENCODE_LAUNCH_SWITCHES
}
const MODEL_VALUES = ['--model', '--effort']
export const CLAUDE_VARIADIC = [
  '--tools',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--add-dir',
  '--mcp-config',
  '--betas',
  '--plugin-dir',
  '--file'
]
export const PERMISSION_LAUNCH_GRAMMARS: readonly AgentStartupShell[] = [
  'posix',
  'powershell',
  'cmd'
]

function words(text: string): string[] {
  const parsed = tokenizeStartupCommand(text, 'posix')
  return parsed.ok ? parsed.tokens : []
}

export function optionName(agent: TuiAgent, token: string): string {
  // Why: Go flags like agy's -mode are multi-letter single-dash names, not packed -m<value>.
  if (
    agent !== 'antigravity' &&
    ((agent === 'codex' && /^-[acsipC].+/.test(token)) || /^-m.+/.test(token))
  ) {
    return token.slice(0, 2)
  }
  return token.split('=', 1)[0]
}

/** Literal CLI roots: shell quoting is already removed; TOML quoted keys are not decoded. */
function isPermissionConfig(value: string | undefined): boolean {
  if (!value?.includes('=')) {
    return false
  }
  const root = value.slice(0, value.indexOf('=')).trim().split('.')[0]
  return CODEX_PERMISSION_CONFIG_ROOTS.some((key) => key === root)
}

type PermissionOptionInventory = {
  values: Set<string>
  carriers: Set<string>
  switches: Set<string>
}
export function permissionOptionInventory(agent: TuiAgent): PermissionOptionInventory {
  const forms = agentChoiceCliForms(agent)
  const recipes = agentPermissionChoices(agent).flatMap((choice) => {
    const tokens = words(agentPermissionArgs(agent, choice))
    return tokens.map((token, index) => ({ token, next: tokens[index + 1] }))
  })
  const carriers = new Set(EXTRA_CARRIERS[agent])
  const values = new Set(EXTRA_VALUES[agent])
  const switches = new Set(EXTRA_SWITCHES[agent])
  for (const { token, next } of recipes) {
    if (!token.startsWith('-')) {
      continue
    }
    const name = optionName(agent, token)
    if (name !== '-c' && name !== '--config') {
      carriers.add(name)
    }
    if (token === name && next && !next.startsWith('-')) {
      values.add(name)
    } else {
      switches.add(name)
    }
  }
  for (const { form } of forms) {
    if (form.kind !== 'recipe') {
      form.names.forEach((name) => values.add(name))
    }
  }
  return { carriers, values, switches }
}

/** Bounded root-option ownership. Unknown regions stay uncertain, never rejected. */
export function analyzeAgentChoiceWords(
  agent: TuiAgent,
  tokens: readonly string[],
  inventory = permissionOptionInventory(agent)
) {
  const claude = agent === 'claude' || agent === 'claude-agent-teams' || agent === 'openclaude'
  const required = agentRequiredValueOptions(agent)
  const roles: string[] = []
  const optionIndices = new Set<number>()
  let uncertain = false
  let terminated = false
  const carrierIndices: number[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (terminated) {
      roles[index] = 'positional'
      continue
    }
    if (token === '--' && !uncertain) {
      roles[index] = 'terminator'
      terminated = true
      continue
    }
    const name = optionName(agent, token)
    const inline = token !== name
    const value = inline
      ? token.slice(name.length + (token[name.length] === '=' ? 1 : 0))
      : tokens[index + 1]
    const policy =
      inventory.carriers.has(name) ||
      (agent === 'codex' && ['-c', '--config'].includes(name) && isPermissionConfig(value))
    if (policy) {
      carrierIndices.push(index)
    }
    const knownValue =
      inventory.values.has(name) ||
      required.includes(name) ||
      (['claude', 'claude-agent-teams', 'grok', 'codex'].includes(agent) &&
        MODEL_VALUES.includes(name))
    const known = knownValue || inventory.carriers.has(name) || inventory.switches.has(name)
    roles[index] = uncertain || !known ? 'uncertain' : `option:${name}`
    if (!uncertain && known) {
      optionIndices.add(index)
    }
    if (!known) {
      uncertain = true
    }
    if (!knownValue || inline || uncertain) {
      continue
    }
    const consumesDash = required.includes(name)
    if (value === undefined || (!consumesDash && value.startsWith('-'))) {
      continue
    }
    roles[++index] = uncertain ? 'uncertain' : `value:${name}`
    if (
      (claude && CLAUDE_VARIADIC.includes(name)) ||
      (agent === 'codex' && CODEX_VARIADIC.includes(name)) ||
      (agent === 'copilot' && COPILOT_VARIADIC.some((flag) => flag === name))
    ) {
      while (tokens[index + 1] !== undefined && !tokens[index + 1].startsWith('-')) {
        roles[++index] = uncertain ? 'uncertain' : `value:${name}`
      }
    }
  }
  return { roles, optionIndices, carrier: carrierIndices.length > 0, carrierIndices }
}

export function agentArgsSetPermission(agent: TuiAgent, text: string | null | undefined): boolean {
  return PERMISSION_LAUNCH_GRAMMARS.some((grammar) => {
    const parsed = tokenizeStartupCommand(text ?? '', grammar)
    return parsed.ok && analyzeAgentChoiceWords(agent, parsed.tokens).carrier
  })
}

export function agentChoiceCliForms(agent: TuiAgent) {
  const catalog = getAgentSessionOptionLaunchCatalog(agent)
  const options = [
    ...(catalog?.unknownModelOptions ?? []),
    ...(catalog?.models.flatMap((model) => model.options) ?? [])
  ]
  const forms: { key: string; form: AgentChoiceCliForm }[] = (catalog?.modelApply.cli ?? []).map(
    (form) => ({ key: 'model', form })
  )
  for (const option of options) {
    for (const form of option.apply.cli ?? []) {
      if (
        !forms.some(
          (entry) => entry.key === option.id && JSON.stringify(entry.form) === JSON.stringify(form)
        )
      ) {
        forms.push({ key: option.id, form })
      }
    }
  }
  for (const value of agentPermissionChoices(agent)) {
    const recipe = words(agentPermissionArgs(agent, value))
    if (recipe.length) {
      forms.push({ key: 'permissionMode', form: { kind: 'recipe', words: recipe, value } })
    }
  }
  return forms
}

export function agentPermissionArgsForLaunch(
  agent: TuiAgent,
  choice: AgentPermissionChoice,
  text: string
): string | null {
  return choice === 'own'
    ? ''
    : agentArgsSetPermission(agent, text)
      ? null
      : agentPermissionArgs(agent, allowedAgentPermission(choice))
}
