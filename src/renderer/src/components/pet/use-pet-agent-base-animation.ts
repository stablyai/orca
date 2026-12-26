import { useState } from 'react'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import type { PetAgentBaseAnimation } from '../../../../shared/pets/pet-window-types'
import { createPetBaseAnimationSelector } from './pet-agent-state'

export function usePetAgentBaseAnimation(): PetAgentBaseAnimation {
  const [selectBaseAnimation] = useState(() =>
    createPetBaseAnimationSelector(getAgentStatusEpochNow, AGENT_STATUS_STALE_AFTER_MS)
  )
  return useAppStoreFields(
    ['agentStatusByPaneKey', 'acknowledgedAgentsByPaneKey', 'agentStatusEpoch'],
    selectBaseAnimation
  )
}
