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
    'auto.components.settings.OrchestrationPane.workerAutoReleaseBehavior',
    "Orca closes a finished worker's terminal or chat unless you choose Keep open. If the worker starts again, the countdown restarts when it finishes."
  )
}

export function getWorkerAutoReleaseDelayTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseDelayTitle',
    'Worker auto-close delay (minutes)'
  )
}

export function getWorkerAutoReleaseDelayDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerAutoReleaseDelayDescription',
    'Applies to new countdowns on this host. Countdowns already running keep their deadline.'
  )
}

export function getWorkerAutoReleaseSearchKeywords(): string[] {
  return searchKeywords([
    { key: 'auto.components.settings.orchestration.search.741dfc03fa', fallback: 'worker' },
    {
      key: 'auto.components.settings.OrchestrationPane.workerAutoReleaseKeywordClose',
      fallback: 'close'
    },
    {
      key: 'auto.components.settings.OrchestrationPane.workerAutoReleaseKeywordRelease',
      fallback: 'release'
    }
  ])
}
