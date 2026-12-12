import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { AgentAccessPolicy } from '../../../../../../shared/agent-accounts/access/agent-access-policy'

const EMPTY_POLICY: AgentAccessPolicy = { projects: {}, accounts: {} }
type Snapshot = { policy: AgentAccessPolicy; supported: boolean }

export function useAgentAccessPolicy(environmentId: string | null) {
  const local = useAppStore((state) =>
    state.settings ? (state.settings.agentAccessPolicy ?? EMPTY_POLICY) : undefined
  )
  const [remote, setRemote] = useState<Snapshot | null>(null)
  const [request, setRequest] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!environmentId) {
      return
    }
    const controller = new AbortController()
    setRemote(null)
    void readPolicy(environmentId, controller.signal).then(
      (snapshot) => {
        if (!controller.signal.aborted) {
          setRemote(snapshot)
        }
      },
      (cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(messageOf(cause))
        }
      }
    )
    return () => controller.abort()
  }, [environmentId, request])
  const reload = () => {
    setError(null)
    if (environmentId) {
      setRequest((value) => value + 1)
    } else {
      void reloadLocalPolicy().catch((cause: unknown) => setError(messageOf(cause)))
    }
  }
  return {
    policy: environmentId ? remote?.policy : local,
    supported: !environmentId || remote?.supported,
    saving,
    error,
    reload,
    save: (policy: AgentAccessPolicy) =>
      savePolicy(policy, {
        environmentId,
        update: appStoreActions.updateSettingsOrThrow,
        saving: setSaving,
        error: setError,
        saved: setRemote,
        refresh: () =>
          environmentId
            ? setRequest((value) => value + 1)
            : void reloadLocalPolicy().catch((cause: unknown) => setError(messageOf(cause)))
      })
  }
}

async function readPolicy(environmentId: string, signal: AbortSignal): Promise<Snapshot> {
  const { settings } = await callRuntimeRpc<{
    settings: Partial<GlobalSettings> & { hostSettingWrites?: string[] }
  }>({ kind: 'environment', environmentId }, 'settings.get', undefined, {
    signal,
    timeoutMs: 15_000
  })
  return {
    policy: settings.agentAccessPolicy ?? EMPTY_POLICY,
    supported: settings.hostSettingWrites?.includes('agentAccessPolicy') === true
  }
}

async function reloadLocalPolicy(): Promise<void> {
  const settings = await window.api.settings.get()
  useAppStore.setState((state) => ({
    settings: state.settings
      ? { ...state.settings, agentAccessPolicy: settings.agentAccessPolicy }
      : settings
  }))
}

async function savePolicy(
  policy: AgentAccessPolicy,
  host: {
    environmentId: string | null
    update: (updates: Partial<GlobalSettings>) => Promise<void>
    saving: (value: boolean) => void
    error: (value: string | null) => void
    saved: (value: Snapshot) => void
    refresh: () => void
  }
): Promise<void> {
  host.saving(true)
  host.error(null)
  try {
    if (host.environmentId) {
      const { settings } = await callRuntimeRpc<{ settings: Partial<GlobalSettings> }>(
        { kind: 'environment', environmentId: host.environmentId },
        'settings.update',
        { agentAccessPolicy: policy },
        { timeoutMs: 15_000 }
      )
      host.saved({ policy: settings.agentAccessPolicy ?? EMPTY_POLICY, supported: true })
    } else {
      await host.update({ agentAccessPolicy: policy })
    }
  } catch (cause) {
    host.error(messageOf(cause))
    host.refresh()
  } finally {
    host.saving(false)
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
