import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

export const getDeleteAgentHistorySearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliTitle',
    'Delete agent chat history when a workspace is deleted'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliDescription',
    "Removes a deleted workspace's chats for every agent Orca can show in Agent History."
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
    'Delete Orca chats when a workspace is deleted'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.orcaDescription',
    "Orca chats from deleted workspaces are removed automatically to free disk space. They can't be recovered."
  ),
  keywords: getDeleteAgentHistorySearchEntry().keywords
}))
