import type { SlashCommandDescriptionCopy } from './native-chat-slash-command-descriptions'

export const OMP_SLASH_COMMAND_DESCRIPTIONS: SlashCommandDescriptionCopy = {
  clear: {
    'Clear context while keeping the session': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.clearKeepSession',
        'Clear context while keeping the session'
      )
  },
  context: {
    'Show estimated context usage': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.contextEstimated',
        'Show estimated context usage'
      )
  },
  model: {
    'Open the model selector in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.modelTerminal',
        'Open the model selector in Terminal'
      )
  },
  rename: {
    'Rename the session': (t) =>
      t('components.native-chat.slashCommandDescriptions.renameSession', 'Rename the session')
  },
  new: {
    'Start a new session': (t) =>
      t('components.native-chat.slashCommandDescriptions.newSession', 'Start a new session')
  },
  resume: {
    'Resume a session; without arguments, choose in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.resumeSession',
        'Resume a session; without arguments, choose in Terminal'
      )
  },
  fork: {
    'Fork from a previous message in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.forkMessage',
        'Fork from a previous message in Terminal'
      )
  },
  plan: {
    'Toggle plan mode': (t) =>
      t('components.native-chat.slashCommandDescriptions.planToggle', 'Toggle plan mode')
  },
  usage: {
    'Show provider usage and limits': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.usageProvider',
        'Show provider usage and limits'
      )
  },
  switch: {
    'Open the temporary model selector in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.switch',
        'Open the temporary model selector in Terminal'
      )
  },
  branch: {
    'Rewind to a previous message in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.branch',
        'Rewind to a previous message in Terminal'
      )
  },
  tree: {
    'Browse the session tree in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.tree',
        'Browse the session tree in Terminal'
      )
  },
  session: {
    'Show session information and controls': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.session',
        'Show session information and controls'
      )
  },
  fast: {
    'Toggle priority service tier': (t) =>
      t('components.native-chat.slashCommandDescriptions.fast', 'Toggle priority service tier')
  },
  tools: {
    'Show tools visible to the agent': (t) =>
      t('components.native-chat.slashCommandDescriptions.tools', 'Show tools visible to the agent')
  },
  jobs: {
    'Show background jobs': (t) =>
      t('components.native-chat.slashCommandDescriptions.jobs', 'Show background jobs')
  },
  git: {
    'Open the Git viewer in Terminal': (t) =>
      t('components.native-chat.slashCommandDescriptions.git', 'Open the Git viewer in Terminal')
  },
  export: {
    'Export the session to HTML': (t) =>
      t('components.native-chat.slashCommandDescriptions.export', 'Export the session to HTML')
  },
  settings: {
    'Open settings in Terminal': (t) =>
      t('components.native-chat.slashCommandDescriptions.settings', 'Open settings in Terminal')
  },
  extensions: {
    'Open the extension dashboard in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.extensions',
        'Open the extension dashboard in Terminal'
      )
  },
  hotkeys: {
    'Show keyboard shortcuts in Terminal': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.hotkeys',
        'Show keyboard shortcuts in Terminal'
      )
  }
}
