import type { TuiAgent } from './tui-agent'
import {
  getOrcaCliCommandNameForPlatform,
  skipsLinuxOrcaCliRename
} from '../../cli/orca-cli-command-name'
import type { TuiAgentConfig, TuiAgentConfigSource } from './tui-agent-config-types'
import { MINIMAX_CODE_SUBCOMMANDS } from '../../agent-status/process/minimax-code-non-interactive-command'

// Names Pi 0.73.1 and 1.12.0 dispatch when they are the first argument.
const PI_SUBCOMMANDS = ['install', 'remove', 'uninstall', 'update', 'list', 'config', 'mcp', 'auth']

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
    // Why: a trailing `--disallowedTools Agent` or `--debug` default arg would take the prompt as its value (#48072).
    argvPromptSeparator: '--',
    pasteNeedsTypedRequest: true,
    // Native --prefill avoids paste-after-ready races (https://github.com/stablyai/orca/pull/926).
    draftPromptFlag: '--prefill',
    preflightTrust: 'claude',
    // Why: CLAUDE_CODE_DISABLE_TERMINAL_TITLE drops the `✳` title tui-idle waits on (#22655).
    draftPasteReadySignal: 'claude-composer-prompt',
    workerStartReadsComposerMarker: true,
    // Why: Claude decodes CSI-u Ctrl+Enter on local ConPTY; CR made a remapped ctrl+enter act as Enter (#29711).
    ctrlEnterEncoding: 'csi-u',
    // Why: mitigation for Claude Code reading CSI 3;5~ as Delete, even in kitty mode; \ed deletes the next word (#65693).
    ctrlDeleteEncoding: 'esc-d'
  },
  'claude-agent-teams': {
    // This launch mode uses Orca’s CLI wrapper rather than a separate agent binary.
    detectCmd: 'orca',
    detectCmdAliases: ['orca-dev', 'orca-ide'],
    // Orca’s always-present shim alone must not report installed Agent Teams without Claude.
    detectRequiredCommands: ['claude'],
    // Windows/WSL use Claude’s in-process fallback, not this native-pane/tmux wrapper.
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
    // Why: `ante --prompt` is headless (runs once and exits), so launch the bare TUI and inject after startup.
    promptInjectionMode: 'stdin-after-start'
  },
  trae: {
    // Use TRAE CN’s unique traecli alias; unrelated bytedance/trae-agent also installs trae-cli.
    detectCmd: 'traecli',
    promptInjectionMode: 'argv',
    // Cobra’s -- stops subcommands and flags from consuming prompt text such as help/config/-….
    argvPromptSeparator: '--'
  },
  opencode: {
    detectCmd: 'opencode',
    promptInjectionMode: 'flag-prompt',
    // Why: opencode enables bracketed paste before its composer mounts; wait for the post-\x1b[?2004h show-cursor so paste lands.
    draftPasteReadySignal: 'render-cursor-after-bracketed-paste',
    // OpenCode 2 renders input before loading its agent list; only the later agent/model row proves submit readiness.
    submitPasteReadySignal: 'opencode-agent-row',
    // Two Windows ConPTY hosts enabled paste at ~4.8s and composer readiness at ~10s; the 8s default pasted blind. Signals arrived reliably (#22479).
    draftPasteReadyTimeoutMs: 20_000,
    // Why: OpenCode inserts a paste asynchronously and drops an Enter that beats it, leaving `[Pasted ~N lines]` held (#45760).
    // One retry: the paste lands well within the first recheck; a refusal after that is OpenCode's own (no model).
    submitRetryBudgetMs: 1000,
    // Why: OpenCode decodes CSI-u Ctrl+Enter without local ConPTY kitty negotiation (#25372).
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
    // The private server inherits this pane's hook endpoint and identity.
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
    // Mirror OpenCode’s cursor gate by parity; MiMo startup has not been separately validated.
    draftPasteReadySignal: 'render-cursor-after-bracketed-paste'
  },
  // Why: the CLI sets process.title to minimax-code; `--` keeps multi-word prompts positional, but a bare subcommand name still dispatches.
  // prettier-ignore
  'minimax-code': { detectCmd: 'mcode', expectedProcess: 'minimax-code', promptInjectionMode: 'argv', argvPromptSeparator: '--', argvReservedPrompts: MINIMAX_CODE_SUBCOMMANDS },
  pi: {
    detectCmd: 'pi',
    promptInjectionMode: 'argv',
    // Why: Pi rejects an unknown `-x` and reads `--word` as an extension flag; `--` ends options (pi 0.84.3+).
    argvPromptSeparator: '--',
    // Why: Pi 0.84.2 and older read `--` as a flag and eat the prompt, so plain prompts keep their old launch.
    argvPromptSeparatorDashPromptsOnly: true,
    // Why: Pi reads `@README.md summarize it` as one file name, even after `--`, and exits when it is missing.
    argvAtPromptsAreFiles: true,
    // Why: `pi update` updates Pi instead of sending the message.
    argvReservedPrompts: PI_SUBCOMMANDS,
    // Pi has no prefill flag; the managed extension seeds env to avoid its long startup paste race.
    draftPromptEnvVar: 'ORCA_PI_PREFILL',
    // Why: until startup finishes, Pi puts a submitted prompt back in its editor, so an early Enter left the dispatch unsent (#54065).
    submitRetryBudgetMs: 20_000,
    // Why: Pi decodes CSI-u; Esc+CR submits after tool subprocesses reset live KKP state (#9703).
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
    // -- forces all later arguments to be messages instead of Prime Agent subcommands/flags.
    argvPromptSeparator: '--',
    // Prime Agent embeds Pi’s CSI-u reader.
    windowsShiftEnterEncoding: 'csi-u'
  },
  qoder: {
    detectCmd: 'qodercli',
    // The documented `qoder` dispatcher still launches the legacy CLI binary.
    detectCmdAliases: ['qoder'],
    promptInjectionMode: 'flag-prompt-interactive',
    preflightTrust: 'qoder',
    draftPasteReadySignal: 'qoder-composer-prompt'
  },
  'qoder-cn': {
    detectCmd: 'qoderclicn',
    detectCmdAliases: ['qodercn'],
    promptInjectionMode: 'flag-prompt-interactive',
    preflightTrust: 'qoder-cn',
    draftPasteReadySignal: 'qoder-composer-prompt'
  },
  gemini: { detectCmd: 'gemini', promptInjectionMode: 'flag-prompt-interactive' },
  antigravity: {
    detectCmd: 'agy',
    promptInjectionMode: 'flag-prompt-interactive',
    // Antigravity trust is exact-path, so every child workspace can show a menu that consumes paste; pre-write trust (agent-trust-presets.ts).
    preflightTrust: 'antigravity',
    // The shell's own 2004h armed the quiet window, so a slow agy start got the paste in cooked mode (#18088).
    draftPasteReadySignal: 'antigravity-composer-prompt',
    draftPasteReadyTimeoutMs: 20_000,
    // agy 1.2.x expands collapsed multiline pastes over seconds; byte ingest finishing does not prove submit readiness.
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
    // The installer ships kiro-cli; preserve kiro as the stored preference ID.
    detectCmd: 'kiro-cli',
    // Kiro trust flags belong to chat, not the top-level command.
    launchCmd: 'kiro-cli chat --tui',
    promptInjectionMode: 'stdin-after-start'
  },
  crush: {
    detectCmd: 'crush',
    promptInjectionMode: 'stdin-after-start'
  },
  aug: {
    // The package installs auggie; preserve aug as the stored preference ID.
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
    // Avoid cmd alias detection colliding with Windows cmd.exe.
    detectCmd: 'command-code',
    // Why: `--trust` skips the first-run trust prompt so it doesn't consume the task text.
    launchCmd: 'command-code --trust',
    promptInjectionMode: 'argv',
    // Why: its parser allows unknown options, but a prompt starting with one of its own flags is read as that flag.
    argvPromptSeparator: '--'
  },
  continue: {
    // Use the actual cn binary; continue resolves to a shell keyword.
    detectCmd: 'cn',
    promptInjectionMode: 'stdin-after-start'
  },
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
    // Why: Droid decodes CSI-u on Windows; the legacy Esc+CR fallback reads as Enter and submits instead of newline.
    windowsShiftEnterEncoding: 'csi-u',
    ctrlEnterEncoding: 'csi-u'
  },
  // The kimi launcher runs as kimi-code; recognize the alias for reuse and dispatch --inject.
  // prettier-ignore
  kimi: { detectCmd: 'kimi', detectCmdAliases: ['kimi-code'], promptInjectionMode: 'stdin-after-start', preflightTrust: 'kimi', draftPasteReadySignal: 'kimi-composer-prompt' },
  'mistral-vibe': {
    // Installers expose vibe; keep mistral-vibe for wrapped installs.
    detectCmd: 'vibe',
    detectCmdAliases: ['mistral-vibe'],
    promptInjectionMode: 'stdin-after-start'
  },
  // Qwen 0.24.7 drops Enter for 500ms after paste on Windows/Node <20; delayed retry is harmless if the first submit landed.
  // prettier-ignore
  'qwen-code': { detectCmd: 'qwen', promptInjectionMode: 'stdin-after-start', preflightTrust: 'qwen-code', submitRetryDelayMs: 1200 },
  rovo: {
    // Rovo is an acli subcommand; passing an instruction there would run one-shot.
    detectCmd: 'acli',
    launchCmd: 'acli rovodev run',
    promptInjectionMode: 'stdin-after-start'
  },
  hermes: {
    detectCmd: 'hermes',
    // Bare hermes opens the classic REPL; --tui selects the hosted full-screen interface.
    launchCmd: 'hermes --tui',
    // Why: Hermes delivers the prompt via its startup-query contract, submitting only after the composer is ready.
    promptInjectionMode: 'hermes-query'
  },
  // prettier-ignore
  openclaw: { detectCmd: 'openclaw', promptInjectionMode: 'stdin-after-start' },
  copilot: {
    detectCmd: 'copilot',
    // Why: `--prompt` exits on completion (kills the hosted session); `-i/--interactive` keeps it interactive.
    promptInjectionMode: 'flag-interactive',
    // Why: first-launch trust menu swallows the bracketed paste; pre-write trust so it skips (see agent-trust-presets.ts).
    preflightTrust: 'copilot',
    draftPasteReadySignal: 'copilot-composer-prompt',
    // Why: org-managed Copilot accounts reject early Enter while policy loads, holding [Paste #1 - N lines] (#44248).
    submitRetryBudgetMs: 15_000
  },
  grok: {
    detectCmd: 'grok',
    // Why: argv (grok takes a positional prompt) so multi-line/special-char text isn't mangled as raw PTY keystrokes.
    promptInjectionMode: 'argv',
    // Why: separator so prompts like `help`/`--version` aren't parsed as Grok CLI syntax.
    argvPromptSeparator: '--',
    // Grok’s shimmering logo never satisfies render quiet; its composer glyph arrives around 0.6s instead of the 8s timeout.
    draftPasteReadySignal: 'grok-composer-prompt',
    ctrlEnterEncoding: 'csi-u'
  },
  muse: {
    detectCmd: 'muse',
    launchCmd: 'muse --trust-workspace',
    // Muse 1.3 treats subcommand-shaped prompts as commands even after `--`.
    promptInjectionMode: 'stdin-after-start',
    // Why: Windows Muse reads console input records (crossterm), so an Enter landing mid-paste stays in its draft (#43126).
    windowsInputRecordPasteNewline: 'alt-enter'
  },
  dsh: {
    detectCmd: 'dsh-tui',
    detectCmdAliases: ['dst'],
    detectRequiredCommands: ['dsh'],
    // A first bare launch opens the session browser instead of the composer.
    launchCmd: 'dsh-tui .',
    expectedProcess: 'dsh',
    promptInjectionMode: 'stdin-after-start',
    // The whale intro keeps repainting behind the ready composer.
    draftPasteReadySignal: 'dsh-composer-prompt',
    // Why: dsh-tui's launchpad (0.17) and chat composer (0.20) refuse Enter, keeping the draft,
    // until its session is ready (1-24 s).
    submitRetryDelayMs: 1000,
    submitRetryBudgetMs: 30_000
  },
  zcode: {
    detectCmd: 'zcode',
    // ZCode sets process.title to zcode-cli; matching only its zcode launch name would reject dispatch as no_agent_detected.
    expectedProcess: 'zcode-cli',
    // ZCode treats positional text as subcommands and -p is headless; inject into the running TUI.
    promptInjectionMode: 'stdin-after-start',
    // Its banner animates indefinitely; wait for the input box corner instead of render quiet.
    draftPasteReadySignal: 'zcode-composer-prompt',
    composerReadyCaptures: ['zcode-composer-ready', 'zcode-app-cli-composer-ready']
  },
  // Why: stdin-after-start's follow-up wrote before Devin's input loop existed (#26302); `devin -- <prompt>` submits reliably.
  // prettier-ignore
  devin: { detectCmd: 'devin', promptInjectionMode: 'argv', argvPromptSeparator: '--' },
  // prettier-ignore
  jcode: { detectCmd: 'jcode', launchCmd: 'jcode', expectedProcess: 'jcode', promptInjectionMode: 'stdin-after-start', suppressOscColorQueryReplies: true },
  // Bare `reasonix` opens its interactive TUI; `-p`/`run` are headless one-shots.
  // prettier-ignore
  reasonix: { detectCmd: 'reasonix', promptInjectionMode: 'stdin-after-start' },
  freehand: {
    detectCmd: 'freehand',
    promptInjectionMode: 'stdin-after-start',
    // Native Windows is untested and Freehand's own TUI gates on Git Bash there.
    detectUnsupportedRuntimes: ['win32'],
    // Trust and resume pickers draw `❯` lists and turn on bracketed paste themselves; neither draws a line-start `› ` row.
    draftPasteReadySignal: 'freehand-composer-prompt',
    composerReadyCaptures: ['freehand-composer-ready', 'freehand-post-trust-composer-ready'],
    draftPasteReadyTimeoutMs: 20_000
  }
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
