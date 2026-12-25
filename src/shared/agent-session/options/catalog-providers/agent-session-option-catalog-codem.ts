import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

// CodeM takes `--model` (on `codem` and on `codem acp`) but has no session setter for it, and its
// two effort lanes (`--intelligence` for Auto, `--reasoning-effort` otherwise) cannot both be
// expressed as one launch flag, so effort is left to the model's own config.
export const CODEM_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  models: [],
  modelApply: agentChoiceCliApply(
    'codem',
    [{ kind: 'value', names: ['--model'], lift: 'separate-and-long-equals' }],
    '--model'
  )
}
