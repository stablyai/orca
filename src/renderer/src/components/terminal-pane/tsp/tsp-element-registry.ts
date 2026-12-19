import type { TspElementMap } from './tsp-element-types'
import { TSP_COMPOSER_ELEMENTS } from './tsp-composer-elements'
import { TSP_CONTROL_ELEMENTS } from './tsp-control-elements'
import { TSP_DATA_ELEMENTS } from './tsp-data-elements'
import { TSP_DOC_ELEMENTS } from './TspDocElement'
import { TSP_LAYOUT_ELEMENTS } from './tsp-layout-elements'
import { TSP_OVERLAY_ELEMENTS } from './tsp-overlay-elements'
import { TSP_PICKER_ELEMENTS } from './tsp-picker-elements'
import { TSP_TEXT_ELEMENTS } from './tsp-text-elements'
import { TSP_TRANSCRIPT_ELEMENTS } from './tsp-transcript-elements'

export const TSP_ELEMENTS: TspElementMap = {
  ...TSP_LAYOUT_ELEMENTS,
  ...TSP_TEXT_ELEMENTS,
  ...TSP_DATA_ELEMENTS,
  ...TSP_DOC_ELEMENTS,
  ...TSP_TRANSCRIPT_ELEMENTS,
  ...TSP_CONTROL_ELEMENTS,
  ...TSP_COMPOSER_ELEMENTS,
  ...TSP_PICKER_ELEMENTS,
  ...TSP_OVERLAY_ELEMENTS
}

/** Kinds advertised to programs: only what Orca draws natively. */
export const TSP_ADVERTISED_KINDS: readonly string[] = Object.keys(TSP_ELEMENTS)
