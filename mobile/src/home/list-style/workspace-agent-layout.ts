import type { AgentActivityDisplayMode } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import { createStoredPreference } from '../../storage/create-stored-preference'

// Simple rows share one phone layout across computers, independent of desktop card settings.
export const { useValue: useWorkspaceAgentLayout, setValue: setWorkspaceAgentLayout } =
  createStoredPreference<AgentActivityDisplayMode>({
    key: 'orca:workspaceAgentLayout',
    initial: 'compact',
    decode: (raw) => (raw === 'full' ? 'full' : 'compact'),
    encode: String,
    saveFailedMessage: 'Workspace agent layout could not be saved'
  })
