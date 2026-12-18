import type { TspElementMap } from './tsp-element-types'
import { TspAgentElement } from './TspAgentElement'
import { TspChecklistElement } from './TspChecklistElement'
import { TspShellElement } from './TspShellElement'
import { TspToolElement } from './TspToolElement'

export const TSP_TRANSCRIPT_ELEMENTS: TspElementMap = {
  tool: TspToolElement,
  agent: TspAgentElement,
  checklist: TspChecklistElement,
  shell: TspShellElement
}
