import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getWorkerSplitTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerSplitTitle',
    'Open worker tabs beside the coordinator'
  )
}

export function getWorkerSplitDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerSplitDescription',
    'Opens workers in the pane that holds other workers from the same tab, or else in a split to the right of the tab that started them.'
  )
}
