import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const getDeleteAgentHistorySearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliTitle',
    'Delete Claude Code and Codex chats with workspaces'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliDescription',
    'Permanently delete Claude Code and Codex transcripts when you delete a workspace.'
  ),
  keywords: [
    ...translateSearchKeyword('components.settings.agents.deleteHistoryWithWorkspace.chat', 'chat'),
    ...translateSearchKeyword(
      'components.settings.agents.deleteHistoryWithWorkspace.chatHistory',
      'delete chat history'
    ),
    ...translateSearchKeyword(
      'components.settings.agents.deleteHistoryWithWorkspace.transcripts',
      'transcripts'
    ),
    ...translateSearchKeyword(
      'components.settings.agents.deleteHistoryWithWorkspace.diskSpace',
      'disk space'
    ),
    ...translateSearchKeyword(
      'components.settings.agents.deleteHistoryWithWorkspace.cleanup',
      'cleanup'
    )
  ]
}))

export const getDeleteOrcaChatsSearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.orcaTitle',
    'Delete Quibo chats with workspaces'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.orcaDescription',
    'Permanently delete Quibo chats when you delete a workspace.'
  ),
  keywords: getDeleteAgentHistorySearchEntry().keywords
}))
