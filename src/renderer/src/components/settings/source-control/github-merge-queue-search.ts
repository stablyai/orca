import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../search/settings-search'

export const GITHUB_MERGE_QUEUE_KEYWORDS = [
  'merge queue',
  'queue',
  'queued',
  'merge train',
  'github',
  'project header',
  'polling'
]

export function getGitHubMergeQueueTitle(t: Translate = translate): string {
  return t('auto.components.settings.GitPane.githubMergeQueueTitle', 'GitHub merge queues')
}

export function getGitHubMergeQueueDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.GitPane.githubMergeQueueDescription',
    "Show a project's merge queue on its sidebar header. Turning this off stops the GitHub reads behind it."
  )
}

export function getGitHubMergeQueueSearchEntry(t: Translate = translate): SettingsSearchEntry {
  return {
    title: getGitHubMergeQueueTitle(t),
    description: getGitHubMergeQueueDescription(t),
    keywords: GITHUB_MERGE_QUEUE_KEYWORDS
  }
}
