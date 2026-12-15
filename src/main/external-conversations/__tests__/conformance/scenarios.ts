// Complete adapter-neutral conformance scenario catalog (design section 5.3).
import type { ConformanceScenario } from './contract'
import { ADMISSION_DM_SCENARIOS } from './scenarios-admission'
import { ADMISSION_GROUP_SCENARIOS } from './scenarios-admission-groups'
import { COMMAND_FILE_HEALTH_SCENARIOS } from './scenarios-commands-files'
import { DELIVERY_SCENARIOS } from './scenarios-delivery'
import { PROMPT_LIFECYCLE_SCENARIOS } from './scenarios-prompts'
import { PROMPT_ACTION_SCENARIOS } from './scenarios-prompts-actions'
import { PROMPT_NEUTRAL_SCENARIOS } from './scenarios-prompts-neutral'
import { TURN_UI_SCENARIOS } from './scenarios-turn-ui'

export const CONFORMANCE_SCENARIOS: readonly ConformanceScenario[] = [
  ...ADMISSION_DM_SCENARIOS,
  ...ADMISSION_GROUP_SCENARIOS,
  ...TURN_UI_SCENARIOS,
  ...PROMPT_NEUTRAL_SCENARIOS,
  ...PROMPT_LIFECYCLE_SCENARIOS,
  ...PROMPT_ACTION_SCENARIOS,
  ...DELIVERY_SCENARIOS,
  ...COMMAND_FILE_HEALTH_SCENARIOS
]

export function findConformanceScenario(id: string): ConformanceScenario | undefined {
  return CONFORMANCE_SCENARIOS.find((scenario) => scenario.id === id)
}
