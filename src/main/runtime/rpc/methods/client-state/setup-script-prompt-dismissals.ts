import { UiAddSetupScriptPromptDismissals } from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { withSetupScriptPromptDismissals } from '../../../../../shared/workspace-setup/setup-script-prompt-dismissals'
import { defineMethod } from '../../core'

export const ADD_SETUP_SCRIPT_PROMPT_DISMISSALS = defineMethod({
  name: 'ui.addSetupScriptPromptDismissals',
  permission: 'workspace',
  share: 'not-shared',
  params: UiAddSetupScriptPromptDismissals,
  handler: ({ keys }, { runtime }) => {
    const saved = runtime.getUIState().setupScriptPromptDismissedRepoIds
    const next = withSetupScriptPromptDismissals(saved, keys)
    if (next !== saved) {
      runtime.updateUIState({ setupScriptPromptDismissedRepoIds: next })
    }
    return { ok: true as const }
  }
})
