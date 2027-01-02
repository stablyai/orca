import { searchKeywords } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralConfirmationSearchEntries = createLocalizedCatalog(() => ({
  pinned: {
    title: translate('settings.general.confirmations.pinned', 'Closing a pinned tab'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.867dddea41', 'pinned'],
      ['auto.components.settings.general.search.5250cf0e48', 'pin'],
      ['auto.components.settings.general.search.2a254b725e', 'tab'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.afa37a34e1', 'close'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate(
        'auto.components.settings.GeneralPane.5cb5475664',
        'Confirm before closing pinned tabs'
      )
    ])
  },
  running: {
    title: translate(
      'settings.general.confirmations.running',
      'Closing a running chat or terminal'
    ),
    description: translate(
      'settings.general.confirmations.runningHelp',
      'Ask before stopping an agent or command that’s still running.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['components.settings.terminal.clipboard.search.chat', 'chat'],
      ['auto.components.settings.general.search.terminal', 'terminal'],
      ['auto.components.settings.general.search.running_terminal', 'running'],
      ['auto.components.settings.general.search.agent', 'agent'],
      ['auto.components.settings.general.search.command', 'command'],
      ['auto.components.settings.general.search.confirm', 'confirm'],
      ['auto.components.settings.general.search.close', 'close'],
      ['auto.components.settings.general.search.omp', 'OMP'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate(
        'auto.components.settings.GeneralPane.confirm_running_work_close',
        'Confirm before closing active chats or terminals'
      ),
      [
        'auto.components.settings.terminal.search.1b00063795',
        'Ask before closing running terminals'
      ],
      ['auto.components.settings.terminal.search.process', 'process'],
      ['auto.components.settings.terminal.search.prompt', 'prompt'],
      ['auto.components.settings.terminal.search.stop', 'stop']
    ])
  },
  workspace: {
    id: 'general-skip-delete-worktree-confirm',
    title: translate('settings.general.confirmations.workspace', 'Deleting a workspace'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['auto.components.settings.general.search.df10666259', 'worktree'],
      ['auto.components.settings.general.search.7baf524b04', 'workspace'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate(
        'auto.components.settings.GeneralWorkspaceSettingsSection.c2d4beaf3a',
        'Ask before deleting workspaces'
      )
    ])
  },
  forceDelete: {
    title: translate('settings.general.confirmations.forceDelete', 'Force deleting a workspace'),
    description: translate(
      'settings.general.confirmations.forceDeleteHelp',
      'Its uncommitted changes are lost.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['auto.components.settings.general.search.df10666259', 'worktree'],
      ['auto.components.settings.general.search.7baf524b04', 'workspace'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate('workspaceDeletion.alwaysForceDelete', 'Always force delete')
    ])
  },
  preservedBranch: {
    title: translate(
      'settings.general.confirmations.preservedBranch',
      'Deleting a preserved branch'
    ),
    description: translate(
      'workspaceDeletion.preservedBranchDescription',
      "Git couldn't safely delete it."
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['auto.components.settings.auto.rename.branch.search.9319bd9827', 'branch'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate('workspaceDeletion.alwaysForceDeleteBranches', 'Always delete preserved branches')
    ])
  },
  thread: {
    id: 'general-skip-delete-thread-confirm',
    title: translate('settings.general.confirmations.thread', 'Deleting a thread'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['settings.general.search.keywords.thread', 'thread'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before']
    ])
  },
  automation: {
    id: 'general-skip-delete-automation-confirm',
    title: translate('settings.general.confirmations.automation', 'Deleting an automation'),
    description: translate(
      'settings.general.confirmations.automationHelp',
      'Its run history is deleted too.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['auto.components.settings.general.search.7edf4f69e2', 'automation'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate(
        'auto.components.settings.GeneralWorkspaceSettingsSection.3ae2a59ce9',
        'Ask before deleting automations'
      )
    ])
  },
  chat: {
    id: 'general-skip-delete-chat-confirm',
    title: translate('settings.general.confirmations.chat', 'Deleting a chat'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['components.settings.terminal.clipboard.search.chat', 'chat'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before']
    ])
  },
  artifact: {
    id: 'general-skip-delete-artifact-confirm',
    title: translate('settings.general.confirmations.artifact', 'Deleting an artifact'),
    description: translate(
      'settings.general.confirmations.artifactHelp',
      'Anyone with its public link loses access.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.84c67d0108', 'delete'],
      ['settings.general.search.keywords.artifact', 'artifact'],
      ['settings.general.search.keywords.share', 'share'],
      ['settings.general.search.keywords.link', 'link'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before'],
      translate(
        'auto.components.settings.GeneralWorkspaceSettingsSection.2ffd7c4fc8',
        'Ask before deleting artifacts'
      )
    ])
  },
  phone: {
    id: 'general-skip-remove-phone-confirm',
    title: translate('settings.general.confirmations.phone', 'Removing a phone'),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before']
    ])
  },
  codexReset: {
    title: translate('settings.general.confirmations.codexReset', 'Resetting a Codex limit'),
    description: translate(
      'settings.general.confirmations.codexResetHelp',
      'It uses one reset credit.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.confirmations', 'confirmations'],
      ['auto.components.settings.accounts.search.70d1b8def5', 'codex'],
      ['auto.components.settings.general.search.9f8558233a', 'confirm'],
      ['auto.components.settings.general.search.ca86dd6e27', 'dialog'],
      ['auto.components.settings.general.search.7e9b556873', 'skip'],
      ['auto.components.settings.general.search.0efc9d96ad', 'prompt'],
      ['settings.general.search.keywords.ask_before', 'ask before']
    ])
  }
}))
