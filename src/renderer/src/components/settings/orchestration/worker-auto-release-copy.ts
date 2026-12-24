import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'

export function getWorkerAutoReleaseTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseTitle',
    'Auto-close finished workers'
  )
}

export function getWorkerAutoReleaseDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseDescription',
    'Close the worker’s terminal or chat 2 minutes after it finishes unless you choose Keep open. More work resets the timer.'
  )
}

export function getWorkerAutoReleaseSearchKeywords(): string[] {
  return searchKeywords([
    ['auto.components.settings.orchestration.search.741dfc03fa', 'worker'],
    ['auto.components.settings.OrchestrationPane.workerAutoReleaseKeywordClose', 'close'],
    ['auto.components.settings.OrchestrationPane.workerAutoReleaseKeywordRelease', 'release']
  ])
}
