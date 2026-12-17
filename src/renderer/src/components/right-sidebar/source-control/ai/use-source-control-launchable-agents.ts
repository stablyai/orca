import { useCallback, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  ensureDetectedAgentsForWorktree,
  readAgentInventoryForWorktree,
  readAgentInventoryForTarget
} from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AppState } from '@/store/types'
import { sourceControlLaunchWorkspace } from './source-control-launch-agent-args-applicability'
import {
  acquireAgentLaunchChoices,
  useChatProgramFacts
} from '@/lib/agent-session/launch/inventory/host-chat-program-acquisition'
import { agentsOfferedForLaunch } from '@/lib/agent-session/launch/inventory/host-chat-program'

type LaunchTarget = Parameters<typeof sourceControlLaunchWorkspace>[0]

// Ownership resolution (who runs this worktree) plus the raw detection inventories; the ids these
// read ultimately settle through store actions that close over the live store, so this covers the
// fields that actually move the result rather than every nested field those actions touch.
const detectedAgentIdsFields = [
  ...workspaceOwnerKeys,
  'detectedAgentIds',
  'localDetectedAgentIdsByContext',
  'remoteDetectedAgentIds',
  'runtimeDetectedAgentIds',
  'runtimeAgentDetectionNeedsServerUpdate'
] as const

export function useSourceControlLaunchableAgents(args: {
  target: LaunchTarget
  connectionId: string | null | undefined
  connectionUnavailable: boolean
  active: boolean
}) {
  const { target, connectionId, connectionUnavailable, active } = args
  const { worktreeId, repoId, executionHostId } = target
  const [detecting, setDetecting] = useState(false)
  const workspace = sourceControlLaunchWorkspace(target)
  useChatProgramFacts(workspace, active && !connectionUnavailable)
  // Source Control renders with the dialog closed; only an open dialog lists agents.
  const detected = useAppStoreFields(detectedAgentIdsFields, (state) =>
    !active
      ? null
      : worktreeId
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readAgentInventoryForWorktree only reads the fields listed above (plus store actions that close over the live store).
          readAgentInventoryForWorktree(state as AppState, worktreeId).ids
        : readAgentInventoryForTarget(
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readAgentInventoryForTarget only reads the fields listed above (plus store actions that close over the live store).
            state as AppState,
            typeof connectionId === 'string' ? { kind: 'ssh', connectionId } : { kind: 'local' }
          ).ids
  )
  const refreshAgents = useCallback(async () => {
    if (connectionUnavailable) {
      return { detected: [], launchable: [] }
    }
    setDetecting(true)
    try {
      const choices = await acquireAgentLaunchChoices(
        sourceControlLaunchWorkspace({ worktreeId, repoId, executionHostId }),
        () => {
          const state = useAppStore.getState()
          return worktreeId
            ? ensureDetectedAgentsForWorktree(state, worktreeId)
            : typeof connectionId === 'string'
              ? state.ensureRemoteDetectedAgents(connectionId)
              : state.ensureDetectedAgents()
        }
      )
      return { detected: [...(choices.detected ?? [])], launchable: choices.offered }
    } finally {
      setDetecting(false)
    }
  }, [connectionId, connectionUnavailable, executionHostId, repoId, worktreeId])
  const refreshLaunchableAgents = useCallback(
    async (): Promise<TuiAgent[]> => (await refreshAgents()).launchable,
    [refreshAgents]
  )
  return {
    detecting,
    refreshAgents,
    refreshLaunchableAgents,
    launchableAgents: active
      ? agentsOfferedForLaunch(useAppStore.getState(), workspace, detected)
      : []
  }
}
