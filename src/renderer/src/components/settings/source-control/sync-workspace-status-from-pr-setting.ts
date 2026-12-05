import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { translateSearchKeyword } from '../search/settings-search-keywords'

// One copy for the row, GitPane's filter and the Git search catalog, so a search never shows the
// section while hiding the row, in any language.
export function getSyncWorkspaceStatusFromPRTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRTitle',
    'Sync board status with pull requests'
  )
}

export function getSyncWorkspaceStatusFromPRDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.syncWorkspaceStatusFromPRDescription',
    'Moves a workspace on the board when its linked pull request changes: a draft stays In progress, an open pull request goes to In review, and a merged or closed one goes to Done. A card you move yourself stays put until the pull request changes again. Turning this on also moves workspaces whose pull request already changed.'
  )
}

export function getSyncWorkspaceStatusFromPRKeywords(t: Translate = translate): string[] {
  return [
    ...translateSearchKeyword('auto.components.settings.git.search.board', 'board', undefined, t),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.workspaceStatus',
      'workspace status',
      undefined,
      t
    ),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.pullRequest',
      'pull request',
      undefined,
      t
    ),
    ...translateSearchKeyword('auto.components.settings.git.search.merged', 'merged', undefined, t),
    ...translateSearchKeyword('auto.components.settings.git.search.done', 'done', undefined, t),
    ...translateSearchKeyword(
      'auto.components.settings.git.search.inReview',
      'in review',
      undefined,
      t
    ),
    ...translateSearchKeyword('auto.components.settings.git.search.kanban', 'kanban', undefined, t),
    ...translateSearchKeyword('auto.components.settings.git.search.sync', 'sync', undefined, t)
  ]
}
