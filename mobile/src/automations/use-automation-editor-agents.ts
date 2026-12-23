import {
  useEffect,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileNewTabAgentOption } from '../session/agent-launch/mobile-new-tab-agent-options'
import type { AutomationDraft } from './automation-draft'
import { loadAutomationAgents, type AutomationTargets } from './automation-target-inventory'

export function useAutomationEditorAgents(args: {
  client: RpcClient
  connected: boolean
  setup: AutomationTargets['setups'][number] | undefined
  workspaceMode: AutomationDraft['workspaceMode']
  workspaceId: string
  savedAgentId?: string | null
  reload: number
  original: MutableRefObject<AutomationDraft>
  setDraft: Dispatch<SetStateAction<AutomationDraft>>
}) {
  const { client, connected, setup, workspaceMode, workspaceId, savedAgentId, reload } = args
  const { original, setDraft } = args
  const [agents, setAgents] = useState<MobileNewTabAgentOption[]>([])
  const [agentsLoading, setAgentsLoading] = useState(true)
  // The agent check's failure, kept untranslated: its line follows the language and its kind is read from it.
  const [agentFailure, setAgentFailure] = useState<{ failure: unknown } | null>(null)

  useEffect(() => {
    if (!setup || !connected) {
      setAgentsLoading(false)
      setAgents([])
      setAgentFailure(null)
      return
    }
    let active = true
    const generation = client.getGeneration?.()
    setAgentsLoading(true)
    setAgents([])
    setAgentFailure(null)
    const existingWorkspaceId = workspaceMode === 'existing' ? workspaceId || undefined : undefined
    void loadAutomationAgents(client, setup, existingWorkspaceId, false, savedAgentId)
      .then((options) => {
        if (!active || generation !== client.getGeneration?.()) {
          return
        }
        setAgents(options)
        const agentId = options[0]?.agent ?? null
        // The default agent is part of the untouched form, not an edit to ask about.
        original.current.agentId ??= agentId
        setDraft((current) => (current.agentId ? current : { ...current, agentId }))
      })
      .catch((failure: unknown) => {
        if (active && generation === client.getGeneration?.()) {
          setAgents([])
          setAgentFailure({ failure })
        }
      })
      .finally(() => {
        if (active && generation === client.getGeneration?.()) {
          setAgentsLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [
    client,
    connected,
    savedAgentId,
    setup,
    workspaceMode,
    workspaceId,
    reload,
    original,
    setDraft
  ])

  return { agents, agentsLoading, agentFailure }
}
