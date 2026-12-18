import type { TspElementMap } from './tsp-element-types'
import { TspEditorElement, TspInputElement } from './TspEditorElement'
import { TspSegElement, TspStatusElement } from './TspStatusElements'

export const TSP_COMPOSER_ELEMENTS: TspElementMap = {
  editor: TspEditorElement,
  input: TspInputElement,
  status: TspStatusElement,
  seg: TspSegElement
}
