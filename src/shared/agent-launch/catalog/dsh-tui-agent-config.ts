import type { TuiAgentConfigSource } from './tui-agent-config-types'

export const DSH_TUI_AGENT_CONFIG = {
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
} satisfies TuiAgentConfigSource
