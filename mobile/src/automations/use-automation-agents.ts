import { useEffect, useState } from 'react'
import type { MobileNewTabAgentOption } from '../session/agent-launch/mobile-new-tab-agent-options'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  automationSetupKey,
  loadAutomationAgents,
  type AutomationTargets
} from './automation-target-inventory'

const NO_AGENTS: MobileNewTabAgentOption[] = []

/** The agents that can run in a project, read again only for another project or workspace. */
export function useAutomationAgents(args: {
  client: RpcClient
  connected: boolean
  setup: AutomationTargets['setups'][number] | undefined
  workspaceId: string | undefined
  onRead: (agents: MobileNewTabAgentOption[]) => void
}) {
  const { client, connected, setup, workspaceId, onRead } = args
  const [reload, setReload] = useState(0)
  const scope = setup ? JSON.stringify([automationSetupKey(setup), workspaceId, reload]) : null
  const [read, setRead] = useState<{
    scope: string
    agents: MobileNewTabAgentOption[]
    // Kept untranslated: its line follows the language and its kind is read from it.
    failure?: { error: unknown }
  } | null>(null)
  useEffect(() => {
    if (!setup || !scope || !connected) {
      return
    }
    let active = true
    const generation = client.getGeneration?.()
    // The connection changed path mid-read, so its answer can't be trusted; read again.
    const moved = () => generation !== client.getGeneration?.()
    void loadAutomationAgents(client, setup, workspaceId)
      .then((agents) => {
        if (!active) {
          return
        }
        if (moved()) {
          setReload((count) => count + 1)
        } else {
          setRead({ scope, agents })
          onRead(agents)
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return
        }
        if (moved()) {
          setReload((count) => count + 1)
        } else {
          setRead({ scope, agents: NO_AGENTS, failure: { error } })
        }
      })
    return () => {
      active = false
    }
  }, [client, connected, scope])
  const found = read?.scope === scope ? read : null
  return {
    agents: found?.agents ?? NO_AGENTS,
    loading: scope !== null && found === null,
    failure: found?.failure,
    retry: () => setReload((count) => count + 1)
  }
}
