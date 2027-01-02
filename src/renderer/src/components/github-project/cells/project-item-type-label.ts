import type { GitHubProjectRowItemType } from '#shared/github/projects/project-types'
import type { Translate } from '@/i18n/use-translate'

export function projectItemTypeLabel(t: Translate, itemType: GitHubProjectRowItemType): string {
  switch (itemType) {
    case 'ISSUE':
      return t('auto.components.github.project.ProjectCell.c5f949e489', 'Issue')
    case 'PULL_REQUEST':
      return t('auto.components.github.project.ProjectCell.d0d0e13a5a', 'PR')
    case 'DRAFT_ISSUE':
      return t('auto.components.github.project.ProjectCell.6efdc0d920', 'Draft')
    case 'REDACTED':
      return t('auto.components.github.project.ProjectCell.8d669084f6', 'Restricted')
  }
}
