import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { preserveLocalAgentAccessPolicy } from '@/store/slices/settings/settings-owner-hydration-publication'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { AgentAccessPolicy } from '../../../../../../shared/agent-accounts/access/agent-access-policy'

const EMPTY_POLICY: AgentAccessPolicy = { projects: {}, accounts: {} }
type Snapshot = { environmentId: string; policy: AgentAccessPolicy; supported: boolean }
// An editor may remount while its previous instance is still saving to this host.
const remoteSaves = new Map<string, Set<Promise<void>>>()

export function useAgentAccessPolicy(environmentId: string | null) {
  const local = useAppStore((state) =>
    state.settings ? (state.settings.agentAccessPolicy ?? EMPTY_POLICY) : undefined
  )
  const [remote, setRemote] = useState<Snapshot | null>(null)
  const selected = remote?.environmentId === environmentId ? remote : null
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
    policy: environmentId ? selected?.policy : local,
    supported: !environmentId || selected?.supported,
    saving,
    error,
    reload,
    save: (policy: AgentAccessPolicy) => {
      const write = savePolicy(policy, {
        environmentId,
        update: appStoreActions.updateSettingsOrThrow,
        saving: setSaving,
        error: setError,
        // A save belongs to the snapshot being edited, even across a reload of the same host.
        saved: (snapshot) =>
          setRemote((current) =>
            current === selected && current?.environmentId === snapshot.environmentId
              ? snapshot
              : current
          ),
        refresh: () =>
          environmentId
            ? setRequest((value) => value + 1)
            : void reloadLocalPolicy().catch((cause: unknown) => setError(messageOf(cause)))
      })
      return environmentId ? trackRemoteSave(environmentId, write) : write
    }
  }
}

async function trackRemoteSave(environmentId: string, write: Promise<void>): Promise<void> {
  const pending = remoteSaves.get(environmentId) ?? new Set<Promise<void>>()
  remoteSaves.set(environmentId, pending)
  pending.add(write)
  try {
    await write
  } finally {
    pending.delete(write)
    if (!pending.size) {
      remoteSaves.delete(environmentId)
    }
  }
}

async function readPolicy(environmentId: string, signal: AbortSignal): Promise<Snapshot> {
  const pending = remoteSaves.get(environmentId)
  if (pending) {
    await Promise.allSettled(pending)
    signal.throwIfAborted()
  }
  const { settings } = await callRuntimeRpc<{
    settings: Partial<GlobalSettings> & { hostSettingWrites?: string[] }
  }>({ kind: 'environment', environmentId }, 'settings.get', undefined, {
    signal,
    timeoutMs: 15_000
  })
  return {
    environmentId,
    policy: settings.agentAccessPolicy ?? EMPTY_POLICY,
    supported: settings.hostSettingWrites?.includes('agentAccessPolicy') === true
  }
}

async function reloadLocalPolicy(): Promise<void> {
  const settings = await window.api.settings.get()
  publishLocalPolicy(settings)
}

function publishLocalPolicy(settings: GlobalSettings): void {
  useAppStore.setState((state) => ({
    settings: preserveLocalAgentAccessPolicy(
      state.settings,
      state.settings
        ? { ...state.settings, agentAccessPolicy: settings.agentAccessPolicy }
        : settings
    )
  }))
}

async function savePolicy(
  policy: AgentAccessPolicy,
  host: {
    environmentId: string | null
    update: (
      updates: Partial<GlobalSettings>,
      onAcknowledged?: (settings: GlobalSettings) => void
    ) => Promise<void>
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
      host.saved({
        environmentId: host.environmentId,
        policy: settings.agentAccessPolicy ?? EMPTY_POLICY,
        supported: true
      })
    } else {
      await host.update({ agentAccessPolicy: policy }, publishLocalPolicy)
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
