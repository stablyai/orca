import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'

export const getDeleteAgentHistorySearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliTitle',
    'Delete Claude Code and Codex chats with workspaces'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.cliDescription',
    'Permanently delete Claude Code and Codex transcripts when you delete a workspace.'
  ),
  keywords: searchKeywords([
    ['components.settings.agents.deleteHistoryWithWorkspace.chat', 'chat'],
    ['components.settings.agents.deleteHistoryWithWorkspace.chatHistory', 'delete chat history'],
    ['components.settings.agents.deleteHistoryWithWorkspace.transcripts', 'transcripts'],
    ['components.settings.agents.deleteHistoryWithWorkspace.diskSpace', 'disk space'],
    ['components.settings.agents.deleteHistoryWithWorkspace.cleanup', 'cleanup']
  ])
}))

export const getDeleteOrcaChatsSearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.orcaTitle',
    'Delete Orca chats with workspaces'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.orcaDescription',
    'Permanently delete Orca chats when you delete a workspace.'
  ),
  keywords: getDeleteAgentHistorySearchEntry().keywords
}))

export const getDeleteIdleOrcaChatsSearchEntry = createLocalizedCatalog(() => ({
  title: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.idleOrcaTitle',
    'Delete closed Orca chats after'
  ),
  description: translate(
    'components.settings.agents.deleteHistoryWithWorkspace.idleOrcaDescription',
    'Permanently delete closed Orca chats after they sit idle, including in current workspaces. Open tabs, background chats, and bot Home chats are kept.'
  ),
  keywords: getDeleteAgentHistorySearchEntry().keywords
}))
