import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const AGENT_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  compact: {
    'Compress conversation history to save context window': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokCompact',
        'Compress conversation history to save context window'
      )
  },
  'always-approve': {
    'Toggle always-approve mode (skip all permission prompts)': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokAlwaysApprove',
        'Toggle always-approve mode (skip all permission prompts)'
      )
  },
  context: {
    'Show context window usage and session stats': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokContext',
        'Show context window usage and session stats'
      )
  },
  'session-info': {
    'Show session details (model, turns, context usage)': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokSessionInfo',
        'Show session details (model, turns, context usage)'
      )
  },
  'deep-research': {
    'Research with bounded parallel agents, cross-check evidence, and write a cited report': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokDeepResearch',
        'Research with bounded parallel agents, cross-check evidence, and write a cited report'
      )
  },
  workflow: {
    'Launch a saved workflow, list runs, or manage a run (pause, resume, stop, save)': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokWorkflow',
        'Launch a saved workflow, list runs, or manage a run (pause, resume, stop, save)'
      )
  },
  goal: {
    'Set, manage, or check an autonomous goal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.grokGoal',
        'Set, manage, or check an autonomous goal'
      )
  },
  llama: {
    'Manage llama.cpp router models': (t) =>
      t('components.native-chat.slashCommandDescriptions.piLlama', 'Manage llama.cpp router models')
  },
  mcp: {
    'Manage MCP servers: sign in, reconnect, enable or disable, and change exposure': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.piMcp',
        'Manage MCP servers: sign in, reconnect, enable or disable, and change exposure'
      )
  },
  steer: {
    Guide: (t) => t('components.native-chat.slashCommandDescriptions.hermesSteer', 'Guide')
  }
}
