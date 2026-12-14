import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const CODEX_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  clear: {
    'Clear the terminal and start a new chat': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.clearTerminal',
        'Clear the terminal and start a new chat'
      )
  },
  compact: {
    'Compact the conversation': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.compactConversation',
        'Compact the conversation'
      )
  },
  init: {
    'Create an AGENTS.md file': (t) =>
      t('components.native-chat.slashCommandDescriptions.initAgents', 'Create an AGENTS.md file')
  },
  model: {
    'Choose the model and reasoning effort': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.modelAndEffort',
        'Choose the model and reasoning effort'
      )
  },
  ide: {
    'Include IDE context': (t) =>
      t('components.native-chat.slashCommandDescriptions.ide', 'Include IDE context')
  },
  permissions: {
    'Choose what Codex is allowed to do': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.permissions',
        'Choose what Codex is allowed to do'
      )
  },
  keymap: {
    'Remap TUI shortcuts': (t) =>
      t('components.native-chat.slashCommandDescriptions.keymap', 'Remap TUI shortcuts')
  },
  vim: {
    'Toggle Vim mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.vim', 'Toggle Vim mode')
  },
  experimental: {
    'Toggle experimental features': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.experimental',
        'Toggle experimental features'
      )
  },
  approve: {
    'Approve one auto-review retry': (t) =>
      t('components.native-chat.slashCommandDescriptions.approve', 'Approve one auto-review retry')
  },
  memories: {
    'Configure memory use': (t) =>
      t('components.native-chat.slashCommandDescriptions.memories', 'Configure memory use')
  },
  skills: {
    'Manage and use skills': (t) =>
      t('components.native-chat.slashCommandDescriptions.skills', 'Manage and use skills')
  },
  import: {
    'Import setup from Claude Code': (t) =>
      t('components.native-chat.slashCommandDescriptions.import', 'Import setup from Claude Code')
  },
  hooks: {
    'View lifecycle hooks': (t) =>
      t('components.native-chat.slashCommandDescriptions.hooks', 'View lifecycle hooks')
  },
  rename: {
    'Rename the current thread': (t) =>
      t('components.native-chat.slashCommandDescriptions.renameThread', 'Rename the current thread')
  },
  new: {
    'Start a new chat': (t) =>
      t('components.native-chat.slashCommandDescriptions.newChat', 'Start a new chat')
  },
  archive: {
    'Archive this session and exit': (t) =>
      t('components.native-chat.slashCommandDescriptions.archive', 'Archive this session and exit')
  },
  delete: {
    'Delete this session and exit': (t) =>
      t('components.native-chat.slashCommandDescriptions.delete', 'Delete this session and exit')
  },
  resume: {
    'Resume a saved chat': (t) =>
      t('components.native-chat.slashCommandDescriptions.resumeSaved', 'Resume a saved chat')
  },
  fork: {
    'Fork the current chat': (t) =>
      t('components.native-chat.slashCommandDescriptions.forkChat', 'Fork the current chat')
  },
  app: {
    'Continue in Codex Desktop': (t) =>
      t('components.native-chat.slashCommandDescriptions.app', 'Continue in Codex Desktop')
  },
  plan: {
    'Switch to Plan mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.planSwitch', 'Switch to Plan mode')
  },
  default: {
    'Switch to Build mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.buildSwitch', 'Switch to Build mode')
  },
  goal: {
    'Set or view the goal': (t) =>
      t('components.native-chat.slashCommandDescriptions.goal', 'Set or view the goal')
  },
  agent: {
    'Switch the active agent thread': (t) =>
      t('components.native-chat.slashCommandDescriptions.agent', 'Switch the active agent thread')
  },
  subagents: {
    'Switch the active agent thread': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.subagents',
        'Switch the active agent thread'
      )
  },
  side: {
    'Start a side conversation': (t) =>
      t('components.native-chat.slashCommandDescriptions.side', 'Start a side conversation')
  },
  copy: {
    'Copy the last response as markdown': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.copy',
        'Copy the last response as markdown'
      )
  },
  raw: {
    'Toggle raw scrollback mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.raw', 'Toggle raw scrollback mode')
  },
  diff: {
    'Show the working diff': (t) =>
      t('components.native-chat.slashCommandDescriptions.diff', 'Show the working diff')
  },
  mention: {
    'Mention a file': (t) =>
      t('components.native-chat.slashCommandDescriptions.mention', 'Mention a file')
  },
  status: {
    'Show session configuration and usage': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.status',
        'Show session configuration and usage'
      )
  },
  usage: {
    'View account usage': (t) =>
      t('components.native-chat.slashCommandDescriptions.usageAccount', 'View account usage')
  },
  title: {
    'Configure the terminal title': (t) =>
      t('components.native-chat.slashCommandDescriptions.title', 'Configure the terminal title')
  },
  statusline: {
    'Configure the status line': (t) =>
      t('components.native-chat.slashCommandDescriptions.statusline', 'Configure the status line')
  },
  theme: {
    'Choose a syntax highlighting theme': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.theme',
        'Choose a syntax highlighting theme'
      )
  },
  pets: {
    'Choose or hide the terminal pet': (t) =>
      t('components.native-chat.slashCommandDescriptions.pets', 'Choose or hide the terminal pet')
  },
  mcp: {
    'List configured MCP tools': (t) =>
      t('components.native-chat.slashCommandDescriptions.mcp', 'List configured MCP tools')
  },
  plugins: {
    'Browse plugins': (t) =>
      t('components.native-chat.slashCommandDescriptions.plugins', 'Browse plugins')
  },
  logout: {
    'Log out of Codex': (t) =>
      t('components.native-chat.slashCommandDescriptions.logout', 'Log out of Codex')
  },
  exit: {
    'Exit Codex': (t) => t('components.native-chat.slashCommandDescriptions.exit', 'Exit Codex')
  },
  feedback: {
    'Send logs to maintainers': (t) =>
      t('components.native-chat.slashCommandDescriptions.feedback', 'Send logs to maintainers')
  },
  ps: {
    'List background terminals': (t) =>
      t('components.native-chat.slashCommandDescriptions.ps', 'List background terminals')
  },
  stop: {
    'Stop all background terminals': (t) =>
      t('components.native-chat.slashCommandDescriptions.stop', 'Stop all background terminals')
  },
  personality: {
    'Choose a communication style': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.personality',
        'Choose a communication style'
      )
  }
}
