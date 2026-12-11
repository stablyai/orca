import { translate, type Translate } from '../../i18n/mobile-i18n'

export function summarizeChecklist(
  checkedLabels: readonly string[],
  total: number,
  allLabel: string,
  t: Translate = translate
): string {
  if (checkedLabels.length >= total) {
    return allLabel
  }
  if (checkedLabels.length === 0) {
    return t('hostScreen.workspaceOptionControls.none', 'None')
  }
  return checkedLabels.length === 1
    ? checkedLabels[0]
    : t('hostScreen.workspaceOptionControls.selectedCount', '{{count}} of {{total}}', {
        count: checkedLabels.length,
        total
      })
}

export function choiceLabel<Id extends string>(
  choices: readonly { id: Id; label: string }[],
  selected: string
): string {
  return choices.find((choice) => choice.id === selected)?.label ?? ''
}
