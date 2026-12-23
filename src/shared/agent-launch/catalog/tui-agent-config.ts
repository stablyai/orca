import type { TuiAgent } from './tui-agent'
import {
  getOrcaCliCommandNameForPlatform,
  skipsLinuxOrcaCliRename
} from '../../cli/orca-cli-command-name'
import type { TuiAgentConfig, TuiAgentConfigSource } from './tui-agent-config-types'
import { MINIMAX_CODE_SUBCOMMANDS } from '../../agent-status/process/minimax-code-non-interactive-command'

function resolveTuiAgentConfig(source: TuiAgentConfigSource): TuiAgentConfig {
  return {
    ...source,
    launchCmd: source.launchCmd ?? source.detectCmd,
    expectedProcess: source.expectedProcess ?? source.detectCmd
  }
}

const TUI_AGENT_CONFIG_SOURCE: Record<TuiAgent, TuiAgentConfigSource> = {
  claude: {
    detectCmd: 'claude',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--',
    pasteNeedsTypedRequest: true,
    draftPromptFlag: '--prefill',
    preflightTrust: 'claude',
    draftPasteReadySignal: 'claude-composer-prompt',
    workerStartReadsComposerMarker: true,
    // Why: Claude decodes CSI-u Ctrl+Enter on local ConPTY; CR made a remapped ctrl+enter act as Enter (#29711).
    ctrlEnterEncoding: 'csi-u',
    // Why: mitigation for Claude Code reading CSI 3;5~ as Delete, even in kitty mode; \ed deletes the next word (#65693).
    ctrlDeleteEncoding: 'esc-d'
  },
  'claude-agent-teams': {
    detectCmd: 'orca',
    detectCmdAliases: ['orca-dev', 'orca-ide'],
    detectRequiredCommands: ['claude'],
    detectUnsupportedRuntimes: ['win32', 'wsl'],
    launchCmd: 'orca claude-teams',
    launchCmdByPlatform: {
      linux: `${getOrcaCliCommandNameForPlatform('linux')} claude-teams`,
      win32: `${getOrcaCliCommandNameForPlatform('win32')} claude-teams`
    },
    expectedProcess: 'claude',
    promptInjectionMode: 'stdin-after-start',
    pasteNeedsTypedRequest: true,
    preflightTrust: 'claude',
    draftPasteReadySignal: 'claude-composer-prompt',
    workerStartReadsComposerMarker: true,
    // Why: runs the same Claude binary, so Ctrl+Enter and Ctrl+Delete must match `claude`.
    ctrlEnterEncoding: 'csi-u',
    ctrlDeleteEncoding: 'esc-d'
  },
  // Why: their commander parsers read a dash-leading prompt (`- [ ] fix …`) as an unknown option.
  // prettier-ignore
  codebuddy: { detectCmd: 'codebuddy', detectCmdAliases: ['cbc'], promptInjectionMode: 'argv', argvPromptSeparator: '--' },
  // prettier-ignore
  openclaude: { detectCmd: 'openclaude', promptInjectionMode: 'argv', argvPromptSeparator: '--', draftPromptFlag: '--prefill' },
  codex: {
    detectCmd: 'codex',
    promptInjectionMode: 'argv',
    // Why: without it clap reads `- [ ] …`/`-zz` as flags, `exec`/`help` as subcommands, and a trailing `--image` takes the prompt.
    argvPromptSeparator: '--',
    windowsInputRecordPasteNewline: 'alt-enter',
    preflightTrust: 'codex',
    draftPasteReadySignal: 'codex-composer-prompt',
    draftPasteReadyTimeoutMs: 20_000,
    submitRetryDelayMs: 1200
  },
  autohand: { detectCmd: 'autohand', promptInjectionMode: 'stdin-after-start' },
  ante: {
    detectCmd: 'ante',
    promptInjectionMode: 'stdin-after-start'
  },
  trae: {
    detectCmd: 'traecli',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--'
  },
  opencode: {
    detectCmd: 'opencode',
    promptInjectionMode: 'flag-prompt',
    draftPasteReadySignal: 'render-cursor-after-bracketed-paste',
    submitPasteReadySignal: 'opencode-agent-row',
    draftPasteReadyTimeoutMs: 20_000,
    submitRetryBudgetMs: 1000,
    ctrlEnterEncoding: 'csi-u',
    // Why: OpenCode binds Home/End to first/last message and Ctrl+A/E to input line start/end.
    kittyCmdArrowEncoding: 'ctrl-a-e',
    composerReadyCaptures: [
      'opencode-1-18-32-timed-boot-slow',
      'opencode-1-18-32-timed-boot-hidden-pane',
      'opencode-1-18-32-timed-first-launch',
      'opencode-cmd-2-0-21-timed-warm-server'
    ]
  },
  opencode2: {
    detectCmd: 'opencode2',
    launchCmd: 'opencode2 --standalone',
    promptInjectionMode: 'flag-prompt',
    draftPasteReadySignal: 'render-cursor-after-bracketed-paste',
    submitPasteReadySignal: 'opencode-agent-row',
    draftPasteReadyTimeoutMs: 20_000,
    submitRetryBudgetMs: 1000,
    kittyCmdArrowEncoding: 'ctrl-a-e',
    composerReadyCaptures: [
      'opencode-2-0-18-timed-boot-hidden-pane',
      'opencode-2-0-21-timed-cold-standalone',
      'opencode-2-0-21-timed-cold-standalone-hidden-pane',
      'opencode-2-0-21-timed-natural-load-enter-dropped',
      'opencode-2-0-14-timed-cold-standalone'
    ]
  },
  'mimo-code': {
    detectCmd: 'mimo',
    promptInjectionMode: 'flag-prompt',
    draftPasteReadySignal: 'render-cursor-after-bracketed-paste'
  },
  // Why: the CLI sets process.title to minimax-code; `--` keeps multi-word prompts positional, but a bare subcommand name still dispatches.
  // prettier-ignore
  'minimax-code': { detectCmd: 'mcode', expectedProcess: 'minimax-code', promptInjectionMode: 'argv', argvPromptSeparator: '--', argvReservedPrompts: MINIMAX_CODE_SUBCOMMANDS },
  pi: {
    detectCmd: 'pi',
    promptInjectionMode: 'argv',
    draftPromptEnvVar: 'ORCA_PI_PREFILL',
    submitRetryBudgetMs: 20_000,
    windowsShiftEnterEncoding: 'csi-u'
  },
  omp: {
    detectCmd: 'omp',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--',
    draftPromptEnvVar: 'ORCA_OMP_PREFILL',
    // Why: while OMP starts it takes a pasted prompt but not the Enter written with it, so the prompt stays in its editor.
    submitRetryBudgetMs: 20_000,
    // OMP embeds Pi’s CSI-u reader; preserve newline encoding after live Kitty state resets.
    windowsShiftEnterEncoding: 'csi-u'
  },
  'prime-agent': {
    detectCmd: 'prime-agent',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--',
    windowsShiftEnterEncoding: 'csi-u'
  },
  qoder: {
    detectCmd: 'qodercli',
    detectCmdAliases: ['qoder'],
    promptInjectionMode: 'flag-prompt-interactive',
    preflightTrust: 'qoder'
  },
  'qoder-cn': {
    detectCmd: 'qoderclicn',
    detectCmdAliases: ['qodercn'],
    promptInjectionMode: 'flag-prompt-interactive',
    preflightTrust: 'qoder-cn'
  },
  gemini: { detectCmd: 'gemini', promptInjectionMode: 'flag-prompt-interactive' },
  antigravity: {
    detectCmd: 'agy',
    promptInjectionMode: 'flag-prompt-interactive',
    // Antigravity trust is exact-path, so every child workspace can show a menu that consumes paste; pre-write trust (agent-trust-presets.ts).
    preflightTrust: 'antigravity',
    draftPasteReadySignal: 'antigravity-composer-prompt',
    draftPasteReadyTimeoutMs: 20_000,
    submitLineSettleMsPerLine: 45,
    suppressOscColorQueryReplies: true
  },
  aider: { detectCmd: 'aider', promptInjectionMode: 'stdin-after-start' },
  goose: {
    detectCmd: 'goose',
    promptInjectionMode: 'stdin-after-start'
  },
  amp: {
    detectCmd: 'amp',
    promptInjectionMode: 'stdin-after-start'
  },
  kilo: {
    detectCmd: 'kilo',
    promptInjectionMode: 'stdin-after-start'
  },
  kiro: {
    detectCmd: 'kiro-cli',
    launchCmd: 'kiro-cli chat --tui',
    promptInjectionMode: 'stdin-after-start'
  },
  crush: {
    detectCmd: 'crush',
    promptInjectionMode: 'stdin-after-start'
  },
  aug: {
    detectCmd: 'auggie',
    promptInjectionMode: 'stdin-after-start'
  },
  cline: { detectCmd: 'cline', promptInjectionMode: 'stdin-after-start' },
  freebuff: {
    detectCmd: 'freebuff',
    promptInjectionMode: 'stdin-after-start'
  },
  codebuff: {
    detectCmd: 'codebuff',
    promptInjectionMode: 'stdin-after-start'
  },
  'command-code': {
    detectCmd: 'command-code',
    launchCmd: 'command-code --trust',
    promptInjectionMode: 'argv',
    // Why: its parser allows unknown options, but a prompt starting with one of its own flags is read as that flag.
    argvPromptSeparator: '--'
  },
  continue: { detectCmd: 'cn', promptInjectionMode: 'stdin-after-start' },
  cursor: {
    detectCmd: 'cursor-agent',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--',
    // Why: first-launch trust menu swallows the bracketed paste; pre-write the .workspace-trusted marker so it skips (agent-trust-presets.ts).
    preflightTrust: 'cursor',
    // Why: a busy Cursor can read the paste only after Enter (0.8-1.4 s late on macOS) and keep `[Pasted text #N +M lines]` held (#20695).
    submitRetryBudgetMs: 3000
  },
  droid: {
    detectCmd: 'droid',
    promptInjectionMode: 'argv',
    windowsShiftEnterEncoding: 'csi-u',
    ctrlEnterEncoding: 'csi-u'
  },
  kimi: {
    preflightTrust: 'kimi',
    detectCmd: 'kimi',
    detectCmdAliases: ['kimi-code'],
    promptInjectionMode: 'stdin-after-start'
  },
  'mistral-vibe': {
    detectCmd: 'vibe',
    detectCmdAliases: ['mistral-vibe'],
    promptInjectionMode: 'stdin-after-start'
  },
  // prettier-ignore
  'qwen-code': { detectCmd: 'qwen', promptInjectionMode: 'stdin-after-start', preflightTrust: 'qwen-code', submitRetryDelayMs: 1200 },
  rovo: {
    detectCmd: 'acli',
    launchCmd: 'acli rovodev run',
    promptInjectionMode: 'stdin-after-start'
  },
  hermes: {
    detectCmd: 'hermes',
    launchCmd: 'hermes --tui',
    promptInjectionMode: 'hermes-query'
  },
  // prettier-ignore
  openclaw: { detectCmd: 'openclaw', promptInjectionMode: 'stdin-after-start' },
  copilot: {
    detectCmd: 'copilot',
    promptInjectionMode: 'flag-interactive',
    preflightTrust: 'copilot',
    draftPasteReadySignal: 'copilot-composer-prompt',
    submitRetryBudgetMs: 15_000
  },
  grok: {
    detectCmd: 'grok',
    promptInjectionMode: 'argv',
    argvPromptSeparator: '--',
    draftPasteReadySignal: 'grok-composer-prompt',
    ctrlEnterEncoding: 'csi-u'
  },
  muse: {
    detectCmd: 'muse',
    launchCmd: 'muse --trust-workspace',
    promptInjectionMode: 'stdin-after-start',
    windowsInputRecordPasteNewline: 'alt-enter'
  },
  dsh: {
    detectCmd: 'dsh-tui',
    detectCmdAliases: ['dst'],
    detectRequiredCommands: ['dsh'],
    launchCmd: 'dsh-tui .',
    expectedProcess: 'dsh',
    promptInjectionMode: 'stdin-after-start',
    draftPasteReadySignal: 'dsh-composer-prompt',
    submitRetryDelayMs: 1000,
    submitRetryBudgetMs: 30_000
  },
  zcode: {
    detectCmd: 'zcode',
    expectedProcess: 'zcode-cli',
    promptInjectionMode: 'stdin-after-start',
    draftPasteReadySignal: 'zcode-composer-prompt',
    composerReadyCaptures: ['zcode-composer-ready', 'zcode-app-cli-composer-ready']
  },
  devin: { detectCmd: 'devin', promptInjectionMode: 'argv', argvPromptSeparator: '--' },
  // prettier-ignore
  jcode: { detectCmd: 'jcode', launchCmd: 'jcode', expectedProcess: 'jcode', promptInjectionMode: 'stdin-after-start', suppressOscColorQueryReplies: true },
  // prettier-ignore
  reasonix: { detectCmd: 'reasonix', promptInjectionMode: 'stdin-after-start' },
  coda: { detectCmd: 'coda', promptInjectionMode: 'stdin-after-start' }
}

export const TUI_AGENT_CONFIG: Record<TuiAgent, TuiAgentConfig> = Object.fromEntries(
  Object.entries(TUI_AGENT_CONFIG_SOURCE).map(([agent, source]) => [
    agent,
    resolveTuiAgentConfig(source)
  ])
) as Record<TuiAgent, TuiAgentConfig>

export function isTuiAgent(value: unknown): value is TuiAgent {
  return typeof value === 'string' && Object.hasOwn(TUI_AGENT_CONFIG, value)
}

export function agentSuppressesOscColorQueryReplies(agent: unknown): boolean {
  return isTuiAgent(agent) && TUI_AGENT_CONFIG[agent].suppressOscColorQueryReplies === true
}

export function getTuiAgentDetectCommands(config: TuiAgentConfig): string[] {
  return [config.detectCmd, ...(config.detectCmdAliases ?? [])]
}

export function getTuiAgentLaunchCommand(
  config: TuiAgentConfig,
  platform: NodeJS.Platform,
  opts?: { isRemote?: boolean }
): string {
  if (platform === 'linux' && skipsLinuxOrcaCliRename(opts?.isRemote)) {
    return config.launchCmd
  }
  return config.launchCmdByPlatform?.[platform] ?? config.launchCmd
}
