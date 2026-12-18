import type { TspElementMap } from './tsp-element-types'
import { TspButtonElement, TspButtonsElement } from './TspButtonElement'
import { TspItemElement, TspListElement } from './TspListElement'
import { TspMenuElement } from './TspMenuElement'
import { TspTabsElement } from './TspTabsElement'

export const TSP_CONTROL_ELEMENTS: TspElementMap = {
  button: TspButtonElement,
  buttons: TspButtonsElement,
  menu: TspMenuElement,
  list: TspListElement,
  item: TspItemElement,
  tabs: TspTabsElement
}
