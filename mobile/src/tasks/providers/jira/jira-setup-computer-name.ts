import type { Translate } from '../../../i18n/mobile-i18n'

/** The destination's name for setup copy; a host and phone that both lack one still read as a computer. */
export function jiraComputerName(t: Translate, label: string | undefined): string {
  return label?.trim() || t('tasks.jiraConnect.unnamedComputer', 'Unnamed computer')
}
