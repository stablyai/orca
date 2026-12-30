import { useEffect, useMemo, useRef, useState } from 'react'
import {
  projectCustomTerminalAgentSummaries,
  type CustomTerminalAgentSummary
} from '#shared/agent-launch/catalog/custom-terminal-agent'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getCatalogPlatform } from '@/lib/agent-catalog/agent-catalog-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  hostSupportsCustomTerminalAgents,
  mutateHostAgentLaunchSettings,
  readHostAgentLaunchSettings,
  subscribeHostAgentLaunchSettings
} from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import {
  CustomTerminalAgentsPanel,
  type CustomTerminalAgentSaveInput
} from './CustomTerminalAgentsPanel'

const LOCAL_TARGET = { kind: 'local' } as const

type RemoteCustomTerminalState = {
  environmentId: string | null
  pairingRevision: number | null
  capabilitySupported: boolean
  agents: CustomTerminalAgentSummary[]
}

type CustomTerminalMutation =
  | { type: 'custom-terminal-agent-upsert'; agent: CustomTerminalAgentSaveInput }
  | { type: 'custom-terminal-agent-remove'; id: string }

export function CustomTerminalAgentsSettingsSection({
  hostScope
}: {
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const isWebClient = isWebClientLocation()
  const scopeEnvironmentId = runtimeTargetEnvironmentId(hostScope.target)
  const servingEnvironment = useAppStoreFields(['runtimeEnvironments'], (state) =>
    isWebClient && scopeEnvironmentId === null ? (state.runtimeEnvironments[0] ?? null) : null
  )
  const targetEnvironmentId =
    scopeEnvironmentId !== null
      ? scopeEnvironmentId
      : isWebClient
        ? (servingEnvironment?.id ?? null)
        : null
  const isLocalDesktop = scopeEnvironmentId === null && !isWebClient

  const targetEnvironmentIdRef = useRef<string | null>(targetEnvironmentId)
  useEffect(() => {
    targetEnvironmentIdRef.current = targetEnvironmentId
  }, [targetEnvironmentId])

  const environment = useAppStoreFields(['runtimeEnvironments'], (state) =>
    targetEnvironmentId
      ? (state.runtimeEnvironments.find((entry) => entry.id === targetEnvironmentId) ?? null)
      : null
  )
  const pairingRevision = environment?.pairingRevision
  const runtimeId = environment?.runtimeId
  const normalizedRevision = pairingRevision ?? null

  const rawLocalAgents = useAppStoreKey('settings', (settings) => settings?.customTerminalAgents)
  const localSummaries = useMemo(
    () => projectCustomTerminalAgentSummaries(rawLocalAgents, getCatalogPlatform()),
    [rawLocalAgents]
  )

  const { remoteState, beginMutation, applyMutationResult } = useRemoteCustomTerminalSettings(
    isLocalDesktop ? null : targetEnvironmentId,
    pairingRevision
  )
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve())
  const mutationSeqRef = useRef(0)

  const ownerFields = {
    ...(pairingRevision !== undefined ? { pairingRevision } : {}),
    ...(runtimeId != null ? { runtimeId } : {})
  }

  // Serialize mutations per scope and publish only the latest reply so overlapping removes
  // cannot overwrite a newer committed snapshot with an older reply from another socket.
  const runMutationForScope = async (mutation: CustomTerminalMutation): Promise<void> => {
    const completedEnvId = targetEnvironmentId
    const completedRevision = normalizedRevision
    if (isWebClient && completedEnvId === null) {
      throw new Error('The serving host is still connecting. Try again in a moment.')
    }
    const seq = ++mutationSeqRef.current
    if (!isLocalDesktop) {
      beginMutation()
    }
    const task = mutationQueueRef.current
      .catch(() => {})
      .then(() => runCustomTerminalMutation(completedEnvId, ownerFields, mutation))
    mutationQueueRef.current = task.then(
      () => undefined,
      () => undefined
    )
    const agents = await task
    if (seq !== mutationSeqRef.current || targetEnvironmentIdRef.current !== completedEnvId) {
      return
    }
    if (completedEnvId === null) {
      await useAppStore.getState().fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
      return
    }
    applyMutationResult(completedEnvId, completedRevision, agents)
  }

  const handleSave = (input: CustomTerminalAgentSaveInput): Promise<void> =>
    runMutationForScope({ type: 'custom-terminal-agent-upsert', agent: input })

  const handleRemove = (id: string): Promise<void> =>
    runMutationForScope({ type: 'custom-terminal-agent-remove', id })

  // Why: an open editor must not submit values to a host that changed after it opened.
  const panelKey = `${targetEnvironmentId ?? 'local'}:${normalizedRevision}`

  if (isLocalDesktop) {
    return (
      <CustomTerminalAgentsPanel
        key={panelKey}
        agents={localSummaries}
        capabilitySupported
        onSave={handleSave}
        onRemove={handleRemove}
      />
    )
  }

  const isCurrent =
    targetEnvironmentId !== null &&
    remoteState.environmentId === targetEnvironmentId &&
    remoteState.pairingRevision === normalizedRevision
  return (
    <CustomTerminalAgentsPanel
      key={panelKey}
      agents={isCurrent ? remoteState.agents : []}
      capabilitySupported={isCurrent ? remoteState.capabilitySupported : false}
      loading={!isCurrent}
      onSave={handleSave}
      onRemove={handleRemove}
    />
  )
}

function useRemoteCustomTerminalSettings(
  environmentId: string | null,
  pairingRevision: number | undefined
): {
  remoteState: RemoteCustomTerminalState
  beginMutation: () => void
  applyMutationResult: (
    targetEnvironmentId: string,
    targetPairingRevision: number | null,
    agents: CustomTerminalAgentSummary[]
  ) => void
} {
  const [remoteState, setRemoteState] = useState<RemoteCustomTerminalState>({
    environmentId: null,
    pairingRevision: null,
    capabilitySupported: false,
    agents: []
  })
  const sequenceRef = useRef(0)

  useEffect(() => {
    if (environmentId === null) {
      return
    }
    const controller = new AbortController()
    const normalizedRevision = pairingRevision ?? null
    let customCapabilityConfirmed = false
    const canPublish = (seq: number): boolean =>
      seq === sequenceRef.current && !controller.signal.aborted && customCapabilityConfirmed

    const refresh = async (): Promise<void> => {
      if (!customCapabilityConfirmed || controller.signal.aborted) {
        return
      }
      const seq = ++sequenceRef.current
      try {
        const snapshot = await readHostAgentLaunchSettings(
          {
            environmentId,
            ...(pairingRevision !== undefined ? { pairingRevision } : {})
          },
          controller.signal
        )
        if (canPublish(seq) && snapshot) {
          setRemoteState({
            environmentId,
            pairingRevision: normalizedRevision,
            capabilitySupported: true,
            agents: snapshot.customTerminalAgents ?? []
          })
        }
      } catch {
        if (canPublish(seq)) {
          setRemoteState((prev) => ({
            environmentId,
            pairingRevision: normalizedRevision,
            capabilitySupported: true,
            agents:
              prev.environmentId === environmentId && prev.pairingRevision === normalizedRevision
                ? prev.agents
                : []
          }))
        }
      }
    }
    const checkCapabilityAndRefresh = async (): Promise<void> => {
      const supported = await hostSupportsCustomTerminalAgents({ environmentId }).catch(() => false)
      if (controller.signal.aborted) {
        return
      }
      customCapabilityConfirmed = supported
      if (!supported) {
        sequenceRef.current += 1
        setRemoteState({
          environmentId,
          pairingRevision: normalizedRevision,
          capabilitySupported: false,
          agents: []
        })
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
      sequenceRef.current += 1
      controller.abort()
      unsubscribe()
      unsubscribeContact()
    }
  }, [environmentId, pairingRevision])

  const beginMutation = (): void => {
    sequenceRef.current += 1
  }

  const applyMutationResult = (
    targetEnvironmentId: string,
    targetPairingRevision: number | null,
    agents: CustomTerminalAgentSummary[]
  ): void => {
    sequenceRef.current += 1
    if (
      environmentId !== targetEnvironmentId ||
      (pairingRevision ?? null) !== targetPairingRevision
    ) {
      return
    }
    setRemoteState({
      environmentId: targetEnvironmentId,
      pairingRevision: targetPairingRevision,
      capabilitySupported: true,
      agents
    })
  }

  return { remoteState, beginMutation, applyMutationResult }
}

async function runCustomTerminalMutation(
  environmentId: string | null,
  ownerFields: { pairingRevision?: number; runtimeId?: string },
  mutation: CustomTerminalMutation
): Promise<CustomTerminalAgentSummary[]> {
  if (environmentId === null) {
    const reply = await callRuntimeRpc(LOCAL_TARGET, 'settings.mutateAgentLaunch', mutation)
    return reply.settings.customTerminalAgents ?? []
  }
  const next = await mutateHostAgentLaunchSettings({ environmentId, ...ownerFields }, mutation)
  return next.customTerminalAgents ?? []
}
