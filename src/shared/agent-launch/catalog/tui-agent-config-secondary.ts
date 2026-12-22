import type { TuiAgent } from './tui-agent'
import type { TuiAgentConfigSource } from './tui-agent-config-types'

// Entries split out of tui-agent-config.ts to stay under its max-lines budget; merged ahead of the primary map.
export const TUI_AGENT_CONFIG_SOURCE_SECONDARY: Partial<Record<TuiAgent, TuiAgentConfigSource>> = {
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
  continue: {
    // Use the actual cn binary; continue resolves to a shell keyword.
    detectCmd: 'cn',
    promptInjectionMode: 'stdin-after-start'
  }
}
