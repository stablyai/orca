import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const OMP_LIVE_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  model: {
    'Show current model selection': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompModel', 'Show current model selection')
  },
  fast: {
    'Toggle fast mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompFast', 'Toggle fast mode')
  },
  prewalk: {
    'Prewalk at the next action': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompPrewalk', 'Prewalk at the next action')
  },
  advisor: {
    'Toggle advisor': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompAdvisor', 'Toggle advisor')
  },
  export: {
    'Export session to HTML file': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompExport', 'Export session to HTML file')
  },
  dump: {
    'Return full transcript as plain text, with LLM request JSON path': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompDump',
        'Return full transcript as plain text, with LLM request JSON path'
      )
  },
  share: {
    'Share session via an encrypted link (share server or secret gist)': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompShare',
        'Share session via an encrypted link (share server or secret gist)'
      )
  },
  browser: {
    'Toggle browser headless vs visible mode': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompBrowser',
        'Toggle browser headless vs visible mode'
      )
  },
  todo: {
    'Manage todos': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompTodo', 'Manage todos')
  },
  session: {
    'Show session information': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompSession', 'Show session information')
  },
  usage: {
    'Show token usage': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompUsage', 'Show token usage')
  },
  stats: {
    'Launch the local stats dashboard': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompStats',
        'Launch the local stats dashboard'
      )
  },
  changelog: {
    'Show changelog': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompChangelog', 'Show changelog')
  },
  tools: {
    'Show available tools': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompTools', 'Show available tools')
  },
  ssh: {
    'Manage SSH connections': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompSsh', 'Manage SSH connections')
  },
  fresh: {
    'Reset provider stream state without changing the local transcript': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompFresh',
        'Reset provider stream state without changing the local transcript'
      )
  },
  shake: {
    'Shake heavy content out of the conversation context': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompShake',
        'Shake heavy content out of the conversation context'
      )
  },
  memory: {
    'Manage memory': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompMemory', 'Manage memory')
  },
  move: {
    'Move the current session to a different directory': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompMove',
        'Move the current session to a different directory'
      )
  },
  marketplace: {
    'Manage plugins from marketplaces': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompMarketplace',
        'Manage plugins from marketplaces'
      )
  },
  plugins: {
    'Manage plugins': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompPlugins', 'Manage plugins')
  },
  'reload-plugins': {
    'Reload all plugins': (t) =>
      t('components.native-chat.slashCommandDescriptions.ompReloadPlugins', 'Reload all plugins')
  },
  force: {
    'Force next turn to use a specific tool': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompForce',
        'Force next turn to use a specific tool'
      )
  },
  autoresearch: {
    'Toggle builtin autoresearch mode, or pass off / clear, or a goal message.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompAutoresearch',
        'Toggle builtin autoresearch mode, or pass off / clear, or a goal message.'
      )
  },
  green: {
    'Generate a prompt to iterate on CI failures until the branch is green': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompGreen',
        'Generate a prompt to iterate on CI failures until the branch is green'
      )
  },
  review: {
    'Launch interactive code review': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompReview',
        'Launch interactive code review'
      )
  },
  init: {
    'Generate AGENTS.md for current codebase': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.ompInit',
        'Generate AGENTS.md for current codebase'
      )
  }
}
