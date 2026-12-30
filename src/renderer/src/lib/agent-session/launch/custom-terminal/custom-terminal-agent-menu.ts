import { useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_LAUNCH_CUSTOM_TERMINAL_AGENTS_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  normalizeCustomTerminalAgents,
  type CustomTerminalAgentSummary
} from '#shared/agent-launch/catalog/custom-terminal-agent'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { getCatalogPlatform } from '@/lib/agent-catalog/agent-catalog-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  readHostAgentLaunchSettings,
  subscribeHostAgentLaunchSettings
} from '@/runtime/agent-launch-settings/agent-launch-settings-transport'

export type CustomTerminalAgentMenuOption = {
  id: string
  label: string
  command: string
}

const EMPTY_CUSTOM_TERMINAL_OPTIONS: CustomTerminalAgentMenuOption[] = []

export function customTerminalAgentMenuOptionsFromSummaries(
  summaries: readonly CustomTerminalAgentSummary[] | undefined
): CustomTerminalAgentMenuOption[] {
  if (!summaries?.length) {
    return []
  }
  const seen = new Set<string>()
  const out: CustomTerminalAgentMenuOption[] = []
  for (const entry of summaries) {
    if (!entry || typeof entry.id !== 'string' || seen.has(entry.id)) {
      continue
    }
    if (typeof entry.label !== 'string' || !entry.label.trim()) {
      continue
    }
    if (typeof entry.command !== 'string' || !entry.command.trim()) {
      continue
    }
    seen.add(entry.id)
    out.push({ id: entry.id, label: entry.label, command: entry.command })
  }
  return out
}

export function customTerminalAgentMenuOptionsFromSettings(
  value: unknown
): CustomTerminalAgentMenuOption[] {
  return normalizeCustomTerminalAgents(value, getCatalogPlatform()).map((entry) => ({
    id: entry.id,
    label: entry.label,
    command: entry.command
  }))
}

export function matchesCustomTerminalAgentMenuOption(
  option: CustomTerminalAgentMenuOption,
  query: string
): boolean {
  const trimmed = query.trim()
  if (!trimmed) {
    return true
  }
  const haystack = `${option.label} ${option.command}`.toLowerCase()
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .every((token) => haystack.includes(token))
}

export function filterCustomTerminalAgentMenuOptions(
  options: readonly CustomTerminalAgentMenuOption[],
  query: string
): CustomTerminalAgentMenuOption[] {
  return options.filter((option) => matchesCustomTerminalAgentMenuOption(option, query))
}

const OWNER_ROUTE_FIELDS = [
  'settings',
  'runtimeEnvironments',
  'folderWorkspaces',
  'repos',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
  'wslMovedProjects'
] as const

const AMBIGUOUS_OWNER_KEY = '__custom_terminal_ambiguous_owner__'
const PENDING_SERVING_OWNER_KEY = '__custom_terminal_pending_serving_owner__'

export function useCustomTerminalAgentMenuOptions(
  worktreeId: string,
  active: boolean
): CustomTerminalAgentMenuOption[] {
  const ownerKey = useAppStoreFields(OWNER_ROUTE_FIELDS, (s) => {
    const owner = runtimeEnvironmentIdForWorkspaceOwner(s, { workspaceId: worktreeId })
    if (owner.kind === 'ambiguous') {
      return AMBIGUOUS_OWNER_KEY
    }
    if (owner.environmentId !== null || !isWebClientLocation()) {
      return owner.environmentId
    }
    return s.runtimeEnvironments[0]?.id ?? PENDING_SERVING_OWNER_KEY
  })
  const environmentId =
    ownerKey === AMBIGUOUS_OWNER_KEY || ownerKey === PENDING_SERVING_OWNER_KEY ? null : ownerKey
  const rawLocalAgents = useAppStoreKey('settings', (s) => s?.customTerminalAgents)
  const localOptions = useMemo(
    () => customTerminalAgentMenuOptionsFromSettings(rawLocalAgents),
    [rawLocalAgents]
  )
  const pairingRevision = useAppStoreFields(['runtimeEnvironments'], (s) =>
    environmentId !== null
      ? (s.runtimeEnvironments.find((env) => env.id === environmentId)?.pairingRevision ?? null)
      : null
  )
  const [remoteState, setRemoteState] = useState<{
    environmentId: string | null
    pairingRevision: number | null
    options: CustomTerminalAgentMenuOption[]
  }>({ environmentId: null, pairingRevision: null, options: [] })

  const latestRefreshRef = useRef(0)
  useEffect(() => {
    if (
      environmentId === null ||
      !active ||
      ownerKey === AMBIGUOUS_OWNER_KEY ||
      ownerKey === PENDING_SERVING_OWNER_KEY
    ) {
      return
    }
    const controller = new AbortController()
    let capabilityConfirmed = false
    const refresh = async (): Promise<void> => {
      if (!capabilityConfirmed || controller.signal.aborted) {
        return
      }
      const refreshId = latestRefreshRef.current + 1
      latestRefreshRef.current = refreshId
      const snapshot = await readHostAgentLaunchSettings(
        {
          environmentId,
          ...(pairingRevision !== null ? { pairingRevision } : {})
        },
        controller.signal
      ).catch(() => null)
      if (
        refreshId === latestRefreshRef.current &&
        !controller.signal.aborted &&
        capabilityConfirmed &&
        snapshot
      ) {
        setRemoteState({
          environmentId,
          pairingRevision,
          options: customTerminalAgentMenuOptionsFromSummaries(snapshot.customTerminalAgents)
        })
      }
    }
    const checkCapabilityAndRefresh = async (): Promise<void> => {
      let supported = false
      try {
        supported = await runtimeEnvironmentSupportsCapability(
          environmentId,
          AGENT_LAUNCH_CUSTOM_TERMINAL_AGENTS_CAPABILITY
        )
      } catch {
        return
      }
      if (controller.signal.aborted) {
        return
      }
      capabilityConfirmed = supported
      if (!supported) {
        latestRefreshRef.current += 1
        setRemoteState({ environmentId: null, pairingRevision: null, options: [] })
        return
      }
      await refresh()
    }
    void checkCapabilityAndRefresh()
    const unsubscribe = subscribeHostAgentLaunchSettings((changedOwner) => {
      if (changedOwner.environmentId === environmentId) {
        void refresh()
      }
    })
    const unsubscribeContact = subscribeRuntimeHostContactRegained(environmentId, () => {
      void checkCapabilityAndRefresh()
    })
    return () => {
      latestRefreshRef.current += 1
      controller.abort()
      unsubscribe()
      unsubscribeContact()
    }
  }, [environmentId, pairingRevision, active, ownerKey])

  return ownerKey === AMBIGUOUS_OWNER_KEY || ownerKey === PENDING_SERVING_OWNER_KEY
    ? EMPTY_CUSTOM_TERMINAL_OPTIONS
    : environmentId === null
      ? localOptions
      : remoteState.environmentId === environmentId &&
          remoteState.pairingRevision === pairingRevision
        ? remoteState.options
        : EMPTY_CUSTOM_TERMINAL_OPTIONS
}
