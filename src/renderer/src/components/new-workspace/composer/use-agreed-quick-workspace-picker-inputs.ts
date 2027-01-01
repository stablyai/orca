import { useCallback } from 'react'
import { useAgreeToLaunchModel } from '@/lib/agent-session/options/use-confirm-agent-default-model'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { QuickWorkspacePickerInputs } from '@/lib/workspace/creation/quick-workspace-agent-selection'
import type { AgentSessionModelCatalogResult } from '#shared/agent-session/agent-session-wire'
import { agentDefaultLaunchModel } from '#shared/agent-session/options/selection/agent-default-model-consent'

/** Ask about the picked model only for the launch that would save it as the agent's default. */
export function useAgreedQuickWorkspacePickerInputs(selection: {
  scope: string
  agent: string | null | undefined
  inputs: QuickWorkspacePickerInputs | undefined
  readCatalog: () => AgentSessionModelCatalogResult | undefined
}) {
  const readSelection = useLatestHandler(() => selection)
  const agreeToLaunchModel = useAgreeToLaunchModel()
  return useCallback(async (): Promise<QuickWorkspacePickerInputs | null> => {
    const before = readSelection()
    const picked = before.inputs ?? {}
    const { launchInputs } = picked
    const options = launchInputs?.chatSessionOptions ?? launchInputs?.sessionOptions
    const asked = options && agreeToLaunchModel(before.agent, before.readCatalog(), options)
    if (!asked || !launchInputs) {
      return picked
    }
    const chatSessionOptions = await asked
    if (!chatSessionOptions) {
      return null
    }
    // A host, pairing or pick can change while the question is open. Its answer only owns that pick.
    const current = readSelection()
    if (
      current.scope !== before.scope ||
      current.inputs !== before.inputs ||
      !agentDefaultLaunchModel(current.readCatalog(), options, current.agent)
    ) {
      return null
    }
    return { ...picked, launchInputs: { ...launchInputs, chatSessionOptions } }
  }, [agreeToLaunchModel, readSelection])
}
