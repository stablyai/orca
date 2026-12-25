import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'

/** The entries for whether a project is listed: hiding it from the sidebar, or removing it. */
export function getRepositoryPresenceSearchEntries(
  repo: Pick<Repo, 'displayName'>,
  t: Translate = translate
): { sidebarVisibility: SettingsSearchEntry; removeProject: SettingsSearchEntry } {
  const removeProject: SettingsSearchEntry = {
    title: t('auto.components.settings.repository.search.bbbe994528', 'Remove project'),
    description: t(
      'auto.components.settings.repository.search.c86478c3d8',
      'Remove this project from Orca.'
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['auto.components.settings.repository.search.3067595d82', 'delete'],
        ['auto.components.settings.repository.search.6469de5368', 'project'],
        ['auto.components.settings.repository.search.cc876ca5f2', 'repository']
      ],
      t
    )
  }
  const sidebarVisibility: SettingsSearchEntry = {
    title: t('sidebar.hiddenProjects.settingsTitle', 'Hide from sidebar'),
    description: t(
      'sidebar.hiddenProjects.settingsDescription',
      "Hides this host's copy of the project from the sidebar, project pickers and the workspace switcher. Its terminals, agents and automations keep running. On a paired Orca server, this hides it for everyone connected to that server."
    ),
    keywords: searchKeywords(
      [
        repo.displayName,
        ['sidebar.hiddenProjects.keywordHide', 'hide'],
        ['sidebar.hiddenProjects.keywordHidden', 'hidden'],
        ['sidebar.hiddenProjects.keywordSidebar', 'sidebar'],
        // Restoring is the same switch, so "show" and "unhide" must find it too.
        ['sidebar.hiddenProjects.keywordShow', 'show'],
        ['sidebar.hiddenProjects.keywordUnhide', 'unhide']
      ],
      t
    )
  }
  return { sidebarVisibility, removeProject }
}
