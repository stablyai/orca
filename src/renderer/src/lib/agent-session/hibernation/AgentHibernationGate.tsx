import { useEffect } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  startAgentHibernationCoordinator,
  stopAgentHibernationCoordinator
} from '@/lib/agent-session/hibernation/agent-hibernation-coordinator'

export function AgentHibernationGate(): null {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalAgentHibernation === true
  )

  useEffect(() => {
    if (!enabled) {
      stopAgentHibernationCoordinator()
      return
    }
    return startAgentHibernationCoordinator()
  }, [enabled])

  return null
}
