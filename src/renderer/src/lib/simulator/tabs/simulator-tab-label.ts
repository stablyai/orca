import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

// Why English: tab labels persist in session state that older builds and remote clients read verbatim.
export const SIMULATOR_DEFAULT_TAB_LABEL = 'Mobile Emulator'
export const SIMULATOR_STARTING_TAB_LABEL = 'Starting…'
export const SIMULATOR_SHUTTING_DOWN_TAB_LABEL = 'Shutting down…'

export function formatSimulatorTabLabel(
  label: string | null | undefined,
  t: Translate = translate
): string {
  if (!label || label === SIMULATOR_DEFAULT_TAB_LABEL) {
    return t('auto.lib.ensure.simulator.tab.372d21d428', 'Mobile Emulator')
  }
  if (label === SIMULATOR_STARTING_TAB_LABEL) {
    return t('components.agentSessionContinuation.starting', 'Starting…')
  }
  if (label === SIMULATOR_SHUTTING_DOWN_TAB_LABEL) {
    return t('auto.lib.ensure.simulator.tab.shuttingDown', 'Shutting down…')
  }
  return label
}
