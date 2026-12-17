import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function getWorkerNativeSubagentsTitle(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerNativeSubagentsTitle',
    'Use native subagent settings'
  )
}

export function getWorkerNativeSubagentsDescription(t: Translate = translate): string {
  return t(
    'auto.components.settings.OrchestrationPane.workerNativeSubagentsDescription',
    'Let workers follow their own agent’s rules for using subagents. They still need an explicit request to start other Orca workers.'
  )
}
