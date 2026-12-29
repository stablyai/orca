import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { AGENT_PROMPT_FLAGS } from '#shared/agent-launch/catalog/agent-prompt-flags'
import {
  COPILOT_LAUNCH_VALUE_OPTIONS,
  COPILOT_VARIADIC
} from '#shared/agent-launch/permissions/copilot-launch-option-names'
import { GROK_LAUNCH_VALUE_OPTIONS } from '#shared/agent-launch/permissions/grok-launch-option-names'
import { OMP_LAUNCH_VALUE_OPTIONS } from '#shared/agent-launch/permissions/omp-launch-option-names'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { codexArgsStartTui } from '#shared/agent-launch/startup/codex-shared-server-command'
import { hermesOptionTakesValue } from '#shared/agent-launch/startup/hermes-profile-flag'
import { isHeadlessOneShotAgentCommand } from '#shared/agent-status/process/agent-headless-command'
import {
  agentArgOptionTokens,
  agentRequiredValueOptions
} from '#shared/agent-session/options/launch/agent-session-option-agent-args'
import { isOpenCodeRunCommand } from '#shared/agent-status/process/opencode-headless-command'
import { isPrintModeHeadlessOneShotCommand } from '#shared/agent-status/process/print-mode-headless-command'
import { classifyClaudeArgv } from '#shared/agent-status/title/claude-cli-argv-classification'
import {
  NON_SESSION_SUBCOMMANDS as CLAUDE_TOOLS,
  ROOT_OPTIONS as CLAUDE_OPTIONS
} from '#shared/agent-status/title/claude-cli-option-grammar'
import { findOptionOccurrence } from '#shared/cli/command-option-occurrence'
import { OMP_SUBCOMMANDS } from '../../pty/shell-startup/omp-shell-wrapper'

const OPEN_CODE_TOOLS =
  'acp api auth debug export import machine mcp models pair plugin reload run serve service session stats uninstall update upgrade web'.split(
    ' '
  )
// These CLIs reserve positional arguments before `--` for commands, paths or one-shot queries.
const INTERACTIVE_SUBCOMMANDS: Partial<Record<TuiAgent, readonly string[]>> = {
  amp: ['last', 'l'],
  kiro: ['chat'],
  // Copilot takes interactive prompts via -i. Bare words include the old gh copilot utilities.
  copilot: [],
  devin: [],
  zcode: ['tui'],
  jcode: ['connect', 'self-dev', 'selfdev', 'repl'],
  qoder: [],
  'qoder-cn': []
}
const NON_INTERACTIVE_COMMANDS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: [...CLAUDE_TOOLS, 'accept-program', 'agents', 'help', 'import'],
  openclaude:
    'mcp auth skills plugin agents doctor update upgrade install setup-token aimlapi ssh'.split(
      ' '
    ),
  codebuddy: (
    'config mcp sandbox plugin plugins project doctor update install migrate-installer cleanup daemon ' +
    'ps logs kill stop rm respawn agents auto-mode help'
  ).split(' '),
  'command-code':
    'info status help whoami update feedback cloud config providers taste learn-taste mcp skills plugins mods login logout acp'.split(
      ' '
    ),
  // The unversioned binary can also run v1. Its attach and pr commands start the TUI.
  opencode: [
    ...OPEN_CODE_TOOLS,
    ...'agent completion console db generate github plug providers'.split(' ')
  ],
  opencode2: OPEN_CODE_TOOLS,
  'mimo-code':
    'acp agent auth console db debug export generate github import llm-server mcp models plug plugin pr providers run serve session stats uninstall upgrade'.split(
      ' '
    ),
  pi: 'auth config install list mcp remove uninstall update'.split(' '),
  'prime-agent': ['status', 'doctor', 'update', 'shutdown', 'schedule'],
  omp: [
    ...OMP_SUBCOMMANDS,
    ...'anonymize auth bash browser-relay cleanse clip collab compress debug find gc git help if-bench images login mv play predict ps render render-system secrets session sh share size-bench skill spot stream toks wm-bench zsh'.split(
      ' '
    )
  ],
  grok: 'agent clone completions disk-usage doctor du export help inspect leader login logout mcp memory models plugin sessions setup trace update usage v version worker worktree wrap'.split(
    ' '
  ),
  antigravity:
    'acp agent agents changelog conversations help install login logout mcp mic-serve models plugin plugins remote-control server update usage'.split(
      ' '
    ),
  cursor:
    'about acp bedrock create-chat generate-rule help install-shell-integration login logout mcp models plugin rule sandbox status team uninstall-shell-integration update whoami worker'.split(
      ' '
    ),
  droid: 'exec analytics computer daemon loop mcp plugin rules search update work-item'.split(' '),
  muse: ['login', 'logout', 'serve', 'usage'],
  gemini: 'extension extensions hook hooks mcp skill skills gemma models update'.split(' '),
  'qwen-code':
    'agents autofix-pr auth batch board channel daemon extensions hooks mcp memory review sandbox serve sessions update'.split(
      ' '
    ),
  kimi: 'acp app doctor export fork import-sessions install-desktop login migrate provider rc remote session update upgrade vis web'.split(
    ' '
  )
}

const OPEN_CODE_VALUES =
  '--log-level --server --model -m --session -s --agent --port --hostname --mdns-domain --replay-limit'.split(
    ' '
  )
const QODER_VALUES = (
  '--cwd -w --config-dir --add-dir --attachment --worktree --model -m --reasoning-effort --context-window --output-style ' +
  '--resume -r --session-id --name -n --output-format -o --input-format --max-turns --max-output-tokens --prompt-interactive -i ' +
  '--permission-mode --tools --allowed-tools --disallowed-tools --mcp-config --allowed-mcp-server-names --max-model-request-retries ' +
  '--agent --agents --system-prompt --append-system-prompt --settings --setting-sources --plugin-dir --remote-session'
).split(' ')

// Additional values that can precede a subcommand.
const COMMAND_VALUE_OPTIONS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: [...CLAUDE_OPTIONS]
    .filter(([, option]) => option.arity === 'optional')
    .map(([arg]) => arg),
  openclaude: ['--resume', '-r', '--worktree', '-w'],
  qoder: QODER_VALUES,
  'qoder-cn': QODER_VALUES,
  devin:
    '--resume -r --prompt-file --model --permission-mode --process-model --config --verbosity --respect-workspace-trust'.split(
      ' '
    ),
  zcode: (
    '--output-format --browser-use --browser-executable --browser-state --prompt -p --cwd --locale --resume --target ' +
    '--toolsearch-mode --total-tokens-reminder --agent-always-background --mode --surface --workflow-mode --scope -s --model'
  ).split(' '),
  jcode: (
    '-p --provider -C --cwd --remote-working-dir --ssh --ssh-binary --ssh-server-socket --resume --spawn-hotkey --socket ' +
    '--serverless-url --serverless-host -m --model --provider-profile --tool-profile --tools --disabled-tools --mcp-tools --mcp-tools-token-threshold'
  ).split(' '),
  codebuddy:
    '-r --resume --model --agent --permission-mode --settings --session-id --mcp-config --plugin-dir --add-dir'.split(
      ' '
    ),
  'command-code': (
    '--resume -r --sessions --session --name -n --worktree -w -m --model --effort --theme --config --add-dir --permission-mode ' +
    '--mod --mod-option --skill --plugin-dir --cloud --base'
  ).split(' '),
  amp: (
    '--model -m --mode --settings-file --profile --mcp-config --executor --visibility --log-level --log-file ' +
    '--effort --features --runner-dir --attach --project --orb-size --orb-provider --title --plugin-ready-timeout -l --label --space'
  ).split(' '),
  cursor: ['--api-key-file', '--resume', '-w', '--worktree'],
  droid:
    '--auto --model -m --resume --fork --cwd --reasoning-effort -r -w --worktree --settings'.split(
      ' '
    ),
  gemini:
    '-m --model -r --resume --session-id --approval-mode -i --prompt-interactive -w --worktree'.split(
      ' '
    ),
  'prime-agent': ['--model', '--provider', '--mode', '--resume', '--session'],
  opencode: OPEN_CODE_VALUES,
  opencode2: OPEN_CODE_VALUES,
  'mimo-code': OPEN_CODE_VALUES,
  omp: OMP_LAUNCH_VALUE_OPTIONS,
  copilot: [
    ...COPILOT_LAUNCH_VALUE_OPTIONS,
    ...(
      '-i --interactive -C --name -n --resume -r --session-id --connect --share --bash-env --mouse ' +
      '--dynamic-retrieval --extension-preload --extension-sdk-path ' +
      '--mcp-github-auth --output-format --stream --usage-output-file --worktree'
    ).split(' ')
  ],
  pi: ['--mode'],
  grok: [
    ...GROK_LAUNCH_VALUE_OPTIONS,
    '--permission-mode',
    '--model',
    '-m',
    '--resume',
    '-r',
    '--worktree',
    '-w'
  ],
  kimi: ['--model', '-m', '--resume', '--session', '-S'],
  kiro: ['--agent', '--resume-id', '--repo'],
  'qwen-code': ['--model', '-m', '--session-id', '--resume', '-r']
}

// Only skip switches that take no argument. A value like -mprod must never look like -p.
const PACKED_SWITCH_PREFIX: Partial<Record<TuiAgent, RegExp>> = {
  claude: /^-c+(?=[hpvV])/,
  openclaude: /^-c+(?=[hpvV])/,
  codebuddy: /^-[cy]+(?=[hpvV])/,
  'command-code': /^-[cdt]+(?=[hpvV])/,
  copilot: /^-s+(?=[Chinprv])/,
  cursor: /^-f+(?=[hpv])/,
  gemini: /^-[dsy]+(?=[hilpv])/,
  'qwen-code': /^-[cdsy]+(?=[cdhilpvy])/,
  grok: /^-c+(?=[hpv])/,
  kimi: /^-[cy]+(?=[hpV])/,
  kiro: /^-[arv]+(?=[dhlV])/,
  opencode: /^-c+(?=[hpv])/,
  opencode2: /^-c+(?=[hpv])/,
  'mimo-code': /^-c+(?=[hv])/
}

// A prompt or required flag value can itself read "--print".
function normalizeHookOptions(agent: TuiAgent, words: string[]): void {
  const config = TUI_AGENT_CONFIG[agent]
  const mode = config.promptInjectionMode
  const marker =
    mode === 'argv'
      ? config.draftPromptFlag
      : mode === 'hermes-query'
        ? '--query'
        : mode !== 'stdin-after-start'
          ? AGENT_PROMPT_FLAGS[mode]
          : undefined
  const required = agentRequiredValueOptions(agent)
  const prefix = PACKED_SWITCH_PREFIX[agent]
  for (let i = 1; i < words.length && words[i] !== '--'; i++) {
    if (prefix) {
      words[i] = words[i].replace(prefix, '-')
    }
    if (i + 1 === words.length) {
      break
    }
    const option = words[i]
    if (
      option === marker ||
      (agent === 'hermes' && option === '-q') ||
      (agent === 'copilot' && option === '--interactive') ||
      ((agent === 'opencode' || agent === 'opencode2') && option === '-p') ||
      ((agent === 'qwen-code' || agent === 'gemini' || agent === 'qoder' || agent === 'qoder-cn') &&
        (option === '-i' || option === '--prompt-interactive')) ||
      (agent === 'antigravity' && (option === '-i' || option === '-prompt-interactive'))
    ) {
      words[++i] = ''
    } else if (required.includes(option)) {
      i++
      if (words[i].startsWith('-')) {
        words[i] = ''
      }
    }
  }
}

function isAgentToolCommand(
  agent: TuiAgent,
  args: readonly string[],
  afterSeparator?: string
): boolean {
  const excluded = NON_INTERACTIVE_COMMANDS[agent]
  const interactive = INTERACTIVE_SUBCOMMANDS[agent]
  if (!excluded && !interactive) {
    return false
  }
  if (agent === 'claude') {
    const kind = classifyClaudeArgv(args)
    if (kind === 'informational' || kind === 'non-session-subcommand') {
      return true
    }
  }
  const required = agentRequiredValueOptions(agent)
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      if (agent === 'cursor' && arg === 'persist') {
        return ['list', 'stop', 'help'].includes(args[i + 1])
      }
      if (agent === 'amp' && ['thread', 'threads', 't'].includes(arg)) {
        return !['continue', 'c', 'new', 'n'].includes(args[i + 1])
      }
      return interactive ? !interactive.includes(arg) : !!excluded?.includes(arg)
    }
    if (agent === 'copilot' && COPILOT_VARIADIC.some((flag) => flag === arg)) {
      while (i + 1 < args.length && !args[i + 1].startsWith('-')) {
        i++
      }
      continue
    }
    if (
      required.includes(arg) ||
      (COMMAND_VALUE_OPTIONS[agent]?.includes(arg) && !args[i + 1]?.startsWith('-'))
    ) {
      i++
    }
  }
  if (agent === 'copilot') {
    return afterSeparator !== undefined || args.at(-1) === '-i' || args.at(-1) === '--interactive'
  }
  if (agent === 'kiro' || agent === 'amp') {
    return afterSeparator !== undefined
  }
  // After --, Claude still dispatches auth and MCP, but treats job controls as prompts.
  return (
    agent === 'claude' &&
    !!afterSeparator &&
    !['kill', 'logs', 'respawn', 'rm', 'stop', 'help'].includes(afterSeparator) &&
    !!excluded?.includes(afterSeparator)
  )
}

const GEMINI_FLAGS = [
  '--experimental-acp',
  '-v',
  '-p',
  '--prompt',
  '-l',
  '--list-extensions',
  '--list-sessions',
  '--delete-session'
]
const NON_INTERACTIVE_FLAGS: Partial<Record<TuiAgent, readonly string[]>> = {
  claude: [
    '-v',
    '-p',
    '--init-only',
    '--forward-subagent-text',
    '--include-partial-messages',
    '--replay-user-messages',
    '--no-session-persistence',
    '--bare',
    '--safe-mode',
    '--restricted',
    '--bg',
    '--background',
    '--desktop',
    '--cloud',
    '--environment'
  ],
  openclaude: ['-v', '-p', '--bare'],
  codebuddy: ['-v', '-p', '--prepare-offline'],
  devin: ['-p', '--export'],
  zcode: ['-v', '--web'],
  qoder: ['-v'],
  'qoder-cn': ['-v'],
  'command-code': ['-v', '-p', '--rpc'],
  droid: ['-v'],
  codex: ['-v'],
  hermes: ['-z', '--oneshot', '-Q', '--quiet', '--safe-mode', '--ignore-user-config'],
  opencode: ['-v', '--completions', '--wizard', '--get-yargs-completions', '--pure'],
  opencode2: ['-v', '--completions', '--wizard'],
  'mimo-code': ['-v'],
  kiro: ['--no-interactive', '--list-sessions', '-l', '--sessions', '--delete-session', '-d'],
  amp: ['-v', '-x', '--execute', '-ox', '--orb-execute', '--no-tui', '--stream-json-input'],
  grok: ['-v', '-p', '--single', '--prompt-file', '--prompt-json'],
  antigravity: ['--prompt', '--hub', '-hub'],
  cursor: ['-v', '-p'],
  copilot: [
    '-v',
    '-p',
    '--prompt',
    '--server',
    '--headless',
    '--decision',
    '--choice',
    '--attachment',
    '--trust-folder'
  ],
  kimi: ['-p', '--prompt'],
  gemini: GEMINI_FLAGS,
  'qwen-code': [...GEMINI_FLAGS, '--bare', '--safe-mode'],
  pi: ['-v', '--export'],
  omp: ['-v', '--export', '--alias']
}

const QWEN_SWITCHES = (
  '-d --debug -y --yolo -c --continue --fork-session --insecure --chat-recording --experimental-lsp ' +
  '--openai-logging --screen-reader --include-partial-messages --telemetry --telemetry-log-prompts --restore-ask-user-question'
).split(' ')

// Qwen's positional query runs once. A model, profile or resume ID can also be a word.
function qwenRunsQuery(args: readonly string[], hasTrailingPrompt: boolean): boolean {
  if (findOptionOccurrence(args, ['-i', '--prompt-interactive'], true)) {
    return false
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-')) {
      return arg !== 'attach'
    }
    if (!arg.includes('=') && !QWEN_SWITCHES.includes(arg) && !args[i + 1]?.startsWith('-')) {
      i++
    }
  }
  return hasTrailingPrompt
}

// Only bare Hermes and its chat subcommand open an interactive session.
function hermesStartsChat(args: readonly string[]): boolean {
  const query = findOptionOccurrence(args, ['-q', '--query', '--query-file', '--image'], true)
  // A query can exit after one turn. Orca's interactive prompt explicitly selects the TUI.
  const tui = args.some((arg) => arg === '--tui' || arg === '--native' || arg === '--tui-native')
  if (query && (!tui || args.includes('--cli'))) {
    return false
  }
  if (findOptionOccurrence(args, ['--format'], true)?.value === 'stream-json') {
    return false
  }
  let chat = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (hermesOptionTakesValue(args, index)) {
      const value = args[++index]
      if (
        value === undefined ||
        ((arg === '-p' || arg === '--profile') && (!value || value.startsWith('-')))
      ) {
        return false
      }
    } else if (!arg.startsWith('-')) {
      if (chat || arg !== 'chat') {
        return false
      }
      chat = true
    }
  }
  return true
}

export function isInteractiveHookCommand(agent: TuiAgent, invocation: readonly string[]): boolean {
  const words = [...invocation]
  normalizeHookOptions(agent, words)
  const args = agentArgOptionTokens(words.slice(1))
  const flags = [
    '--help',
    '-h',
    '--version',
    '-V',
    '--print',
    '--acp',
    '--list-models',
    ...(NON_INTERACTIVE_FLAGS[agent] ?? [])
  ]
  if (findOptionOccurrence(args, flags, true, agentRequiredValueOptions(agent))) {
    return false
  }
  if (agent === 'codex') {
    return codexArgsStartTui(args)
  }
  if (agent === 'claude') {
    if (findOptionOccurrence(args, ['--input-format'], true)?.value === 'stream-json') {
      return false
    }
    // Claude attaches tmux to the worktree session, but exits without a worktree.
    if (
      findOptionOccurrence(args, ['--tmux'], true) &&
      !findOptionOccurrence(args, ['--worktree', '-w'], true)
    ) {
      return false
    }
  }
  if (
    isAgentToolCommand(agent, args, words[args.length + 2]) ||
    isHeadlessOneShotAgentCommand(agent, words)
  ) {
    return false
  }
  if (agent === 'hermes') {
    return hermesStartsChat(args)
  }
  if (agent === 'kiro') {
    return findOptionOccurrence(args, ['--output-format'], true)?.value !== 'stream-json'
  }
  if (agent === 'qwen-code') {
    return !qwenRunsQuery(args, words.length > args.length + 2)
  }
  if (agent === 'qoder' || agent === 'qoder-cn') {
    return (
      words.length <= args.length + 2 ||
      !!findOptionOccurrence(args, ['-i', '--prompt-interactive'], true)
    )
  }
  if (agent === 'antigravity') {
    return !args.some((arg) => /^-(?:p|prompt|print)(?:=|$)/.test(arg))
  }
  if (agent === 'opencode' || agent === 'opencode2') {
    return !isOpenCodeRunCommand(words)
  }
  if (agent === 'pi' || agent === 'omp') {
    const mode = findOptionOccurrence(args, ['--mode'], true)?.value
    return (
      !(mode && ['rpc', 'rpc-ui', 'json', 'acp'].includes(mode)) &&
      !isPrintModeHeadlessOneShotCommand(words)
    )
  }
  return true
}
