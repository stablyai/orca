import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import { isOrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import {
  resolveOrcaUiString,
  type OrcaUiScope
} from '../../../../../../shared/native-chat/cards/orca-ui-resolve'

/** A component's accessible name: its @accessibility label, its own label, or its Text child's text. */
export function nativeChatCardLabel(
  components: ReadonlyMap<string, OrcaUiComponent>,
  component: OrcaUiComponent,
  scope: OrcaUiScope
): string {
  const accessibility = component['@accessibility']
  if (isOrcaUiObject(accessibility) && accessibility.label !== undefined) {
    return resolveOrcaUiString(accessibility.label, scope)
  }
  if (component.label !== undefined) {
    return resolveOrcaUiString(component.label, scope)
  }
  const child = typeof component.child === 'string' ? components.get(component.child) : undefined
  return child?.component === 'Text' ? resolveOrcaUiString(child.text, scope) : ''
}
