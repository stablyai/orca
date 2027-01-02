import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

// Shared by the row, GitPane's filter and the search catalog so a localized search can't drift between them.
export function getSyncWorkspaceStatusFromPRTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRTitle',
    'Sync board status with pull requests'
  )
}

export function getSyncWorkspaceStatusFromPRDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRDescription',
    'Moves a workspace on the board when its linked pull request changes: a draft moves it to In progress, an open pull request to In review, and a merged one to Done. A pull request closed without merging leaves the card where it is. A card you move yourself stays put until the pull request changes again. Turning this on also moves each workspace whose linked pull request has not been synced yet to the matching column.'
  )
}

export function getSyncWorkspaceStatusFromPRKeywords(t: Translate = translate): string[] {
  return searchKeywords(
    [
      ['auto.components.settings.git.search.board', 'board'],
      ['auto.components.settings.git.search.workspaceStatus', 'workspace status'],
      ['auto.components.settings.git.search.pullRequest', 'pull request'],
      ['auto.components.settings.git.search.merged', 'merged'],
      ['auto.components.settings.git.search.done', 'done'],
      ['auto.components.settings.git.search.inReview', 'in review'],
      ['auto.components.settings.git.search.kanban', 'kanban'],
      ['auto.components.settings.git.search.sync', 'sync']
    ],
    t
  )
}
