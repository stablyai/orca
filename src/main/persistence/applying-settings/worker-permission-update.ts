import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  normalizeAgentPermissionOverrides,
  normalizeAgentWorkerHonorAgentPermission,
  resolveAgentPermission,
  type AgentPermissionSettings
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { legacyChatPermissionWrite } from './legacy-chat-permission-write'

export function changesOptedInPermission(
  current: AgentPermissionSettings,
  committed: AgentPermissionSettings | undefined,
  patch: Partial<GlobalSettings>,
  checkDefault: boolean
): boolean {
  const agents = new Set([
    ...Object.keys(current.agentWorkerHonorAgentPermission ?? {}),
    ...Object.keys(committed?.agentWorkerHonorAgentPermission ?? {}),
    ...Object.keys(patch.agentWorkerHonorAgentPermission ?? {})
  ])
  if (!agents.size) {
    return false
  }
  const overrides =
    'agentPermissionOverrides' in patch
      ? normalizeAgentPermissionOverrides(patch.agentPermissionOverrides)
      : current.agentPermissionOverrides
  const next = { ...current, ...patch, agentPermissionOverrides: overrides }
  for (const agent of agents) {
    if (
      !isTuiAgent(agent) ||
      !(
        current.agentWorkerHonorAgentPermission?.[agent] ||
        committed?.agentWorkerHonorAgentPermission?.[agent] ||
        patch.agentWorkerHonorAgentPermission?.[agent]
      )
    ) {
      continue
    }
    if (
      current.agentPermissionOverrides?.[agent] !== overrides?.[agent] ||
      (checkDefault &&
        resolveAgentPermission(agent, current).choice !==
          resolveAgentPermission(agent, next).choice)
    ) {
      return true
    }
  }
  return false
}

export function allowsPermissionUpdate(
  current: GlobalSettings,
  committed: AgentPermissionSettings | undefined,
  updates: Partial<GlobalSettings>,
  desktop: boolean
): boolean {
  if (changesOptedInPermission(current, committed, updates, !desktop)) {
    return false
  }
  return (
    !('nativeChatPermissionMode' in updates) ||
    desktop ||
    !changesOptedInPermission(current, committed, legacyChatPermissionWrite(current, updates), true)
  )
}

export function applyWorkerPermissionDelta(
  current: AgentPermissionSettings,
  updates: AgentPermissionSettings
): void {
  if ('agentWorkerHonorAgentPermission' in updates) {
    const delta = updates.agentWorkerHonorAgentPermission
    if (delta && Object.keys(delta).length) {
      updates.agentWorkerHonorAgentPermission = normalizeAgentWorkerHonorAgentPermission({
        ...current.agentWorkerHonorAgentPermission,
        ...delta
      })
    } else {
      delete updates.agentWorkerHonorAgentPermission
    }
  }
}
