import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getCloudWorkersTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.cloudWorkersTitle',
    'Let agents start cloud workers'
  )
}

export function getCloudWorkersDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.cloudWorkersDescription',
    "Claude and Codex chats can send long or heavy tasks to their provider's cloud, two at a time per chat. This uses your plan's limits, and Claude's cloud can push a branch and open a pull request by itself. Each chat has its own switch in its Local/Cloud menu."
  )
}

export function getCloudWorkersSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.OrchestrationPane.cloudWorkersKeywordCloud', 'cloud'],
    ['auto.components.settings.orchestration.search.741dfc03fa', 'worker'],
    ['auto.components.settings.OrchestrationPane.cloudWorkersKeywordDelegate', 'delegate']
  ])
}
