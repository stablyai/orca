import { defineFixture } from '../../component-fixtures/component-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type {
  AgentStatusEntry,
  AgentStatusState
} from '../../../../shared/agent-status/contracts/agent-status-types'
import { PetOverlay } from './PetOverlay'
import { ORCA_PET_ID } from './pet-model-ids'

const now = Date.now()

function statuses(state: AgentStatusState | null): ReturnType<typeof acceptedAgentStatuses> {
  if (!state) {
    return acceptedAgentStatuses([])
  }
  const entry: AgentStatusEntry = {
    paneKey: 'tab-1:leaf-1',
    agentType: 'claude',
    prompt: '',
    state,
    updatedAt: now - 1_000,
    stateStartedAt: now - 1_000,
    stateHistory: []
  }
  return acceptedAgentStatuses([[entry.paneKey, entry]])
}

function mood(state: AgentStatusState | null): ReturnType<typeof defineFixture> {
  return defineFixture({
    width: 200,
    store: {
      petId: ORCA_PET_ID,
      petVisible: true,
      petSize: 180,
      agentStatusByPaneKey: statuses(state)
    },
    setup: () =>
      window.localStorage.setItem('pet-overlay-position', JSON.stringify({ x: 0, y: 0 })),
    render: () => (
      <div style={{ position: 'relative', width: 200, height: 200, transform: 'translateZ(0)' }}>
        <PetOverlay />
      </div>
    )
  })
}

export const idle = mood(null)
export const running = mood('working')
export const waiting = mood('waiting')
export const review = mood('done')
