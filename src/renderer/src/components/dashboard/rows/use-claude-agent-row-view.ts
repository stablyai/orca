import { useAgentStatusSelector } from '@/runtime/agent-status/use-agent-status'
import { useCallback, useSyncExternalStore } from 'react'
import type { DashboardAgentRow } from './dashboard-agent-row'
import { useFocusedAgentPaneKey } from '@/components/sidebar/workspace-card/activity/focused-agent-row-highlight'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  readClaudeAgentViews,
  subscribeClaudeAgentViews
} from '@/runtime/provider-accounts/observations/claude-agent-view-observations'
import {
  readTerminalSubagentView,
  subscribeTerminalSubagentViews
} from '@/lib/agent-session/navigation/terminal-subagent-view-state'
import { isPiFamilySubagentTranscriptAgent } from '../../../../../shared/agent-session/subagents/pi-family-subagent-transcript'

export function useClaudeAgentRowView(agent: DashboardAgentRow) {
  const paneKey = agent.activationPaneKey ?? agent.paneKey
  const focused = useFocusedAgentPaneKey(agent.tab.worktreeId) === paneKey
  // Field reads so a preview or timing update on this pane does not re-render the row.
  const agentType = useAgentStatusSelector(paneKey, (entry) => (entry ?? agent.entry).agentType)
  const structuredHostOwned = useAgentStatusSelector(
    paneKey,
    (entry) => (entry ?? agent.entry).structuredHostOwned
  )
  const providerSessionId = useAgentStatusSelector(
    paneKey,
    (entry) => (entry ?? agent.entry).providerSession?.id
  )
  const environmentId = useAppStore((state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, agent.tab.worktreeId)
  )
  const revision = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) => {
    if (!environmentId) {
      return undefined
    }
    const environment = runtimeEnvironments.find((item) => item.id === environmentId)
    return environment?.pairingRevision ?? environment?.createdAt
  })
  const claudeEnabled = agentType === 'claude' && !structuredHostOwned
  const piFamilyEnabled = !structuredHostOwned && isPiFamilySubagentTranscriptAgent(agentType)
  const key = `${environmentId ?? 'local'}:${revision ?? ''}`
  const subscribe = useCallback(
    (listener: () => void) => {
      if (claudeEnabled) {
        return subscribeClaudeAgentViews(
          key,
          runtimeTargetForOwnerEnvironment(environmentId),
          listener
        )
      }
      if (piFamilyEnabled) {
        return subscribeTerminalSubagentViews(listener)
      }
      return () => {}
    },
    [claudeEnabled, piFamilyEnabled, key, environmentId]
  )
  const read = useCallback(() => {
    if (claudeEnabled) {
      return readClaudeAgentViews(key).find(
        (view) => view.paneKey === paneKey && view.sessionId === providerSessionId
      )
    }
    if (piFamilyEnabled && providerSessionId) {
      const openView = readTerminalSubagentView(paneKey)
      return openView?.parentSessionId === providerSessionId ? openView : undefined
    }
    return undefined
  }, [claudeEnabled, piFamilyEnabled, key, paneKey, providerSessionId])
  const view = useSyncExternalStore(subscribe, read, read)
  if (!view) {
    return null
  }
  const current =
    agent.rowSource === 'subagent'
      ? view.agentId === (agent.childRow?.providerId ?? agent.childRow?.id)
      : !view.agentId
  return { current, focused }
}
