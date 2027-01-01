import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import {
  appRuntimeStatusSubscriptions,
  readRuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isRuntimeStatusCompatible } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostTarget
} from '@/store/slices/runtime-host-updates/agent-cli-update-check-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import { agentCliPolicy } from '../../../../../shared/updater/agent-cli-update-mode'
import type { AgentCliUpdateMode as Mode } from '#shared/updater/automatic-update-mode'
import type { AppState } from '@/store/types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'

type Consent = RpcResultByMethod['agentCliUpdate.consentGet']
type Host = { id: string; name: string; key: string; pairing?: number; skip?: 'offline' | 'older' }
type Machine = Host & { consent?: Consent | null }
type Outcome = 'saved' | 'unchanged' | 'offline' | 'older' | 'managed' | 'failed' | 'unconfirmed'
type Result = { machine: Machine; outcome: Outcome }
const slots = new PrioritySemaphore(4)

type Reads = { controller: AbortController; selected: string; requested: Set<string> }
export async function queuedConsent<T>(task: () => Promise<T>, reads?: Reads, key?: string) {
  const priority = reads ? () => (reads.selected === key ? 1 : 2) : 0
  const release = await slots.acquire(priority, reads?.controller.signal)
  const cooldown = new Promise<void>((resolve) => setTimeout(resolve, 1000))
  try {
    return await task()
  } finally {
    void cooldown.then(release)
  }
}

function remote(id: string, statuses: ReturnType<typeof readRuntimeStatuses>) {
  const entry = statuses.get(id)
  const snapshot = entry?.snapshot
  const status = snapshot?.status
  const installation = status?.hostDescriptor?.installationId
  const live =
    snapshot?.verification === 'verified' &&
    !snapshot.sharedHost &&
    !snapshot.retired &&
    snapshot.transport === 'ready'
  const pairing = snapshot?.pairingRevision
  const contact = [entry?.connectionGeneration, entry?.hostContactEpoch, status?.runtimeId]
  const key = JSON.stringify([id, pairing, installation, contact])
  const capable =
    status?.capabilities?.includes('agent-cli-consent.v1') && isRuntimeStatusCompatible(status)
  return { installation, key, live, pairing, capable }
}
type Remote = ReturnType<typeof remote>
const subscribeStatuses = (listener: () => void) =>
  appRuntimeStatusSubscriptions().subscribeStatuses(listener)

function consentMachines(
  environments: AppState['runtimeEnvironments'],
  remotes: Remote[],
  local?: string
) {
  const own = { id: '', key: '', name: translateLocalExecutionHostLabel() }
  const hosts = new Map<string, Host>([[local ?? '', own]])
  const aliases = new Map<string, Host>([['', own]])
  for (const [index, { id, name, pairingRevision, createdAt }] of environments.entries()) {
    const { installation, key, pairing, live, capable } = remotes[index]
    const online = live && pairing === (pairingRevision ?? createdAt)
    const skip = !online ? 'offline' : !capable ? 'older' : !installation ? 'offline' : undefined
    const identity = (online && installation) || key
    const host = hosts.get(identity) ?? { id, name, key, pairing, skip }
    hosts.set(identity, host)
    aliases.set(id, host)
  }
  return { hosts: [...hosts.values()], aliases }
}

function rpc(host: Host, write?: { mode: Mode; expectedRevision: string }, reads?: Reads) {
  const beforeSend = () => {
    reads?.controller.signal.throwIfAborted()
    const now = host.id && remote(host.id, readRuntimeStatuses())
    if (now && (!now.live || !now.capable || now.key !== host.key)) {
      throw new Error('CLI host changed')
    }
  }
  const send = async () => {
    beforeSend()
    const result = await callRuntimeRpc<
      RpcResultByMethod['agentCliUpdate.consentGet' | 'agentCliUpdate.consentSet']
    >(
      agentCliUpdateHostTarget(host.id),
      write ? 'agentCliUpdate.consentSet' : 'agentCliUpdate.consentGet',
      write ?? {},
      {
        timeoutMs: 10000,
        skipCompatibilityCheck: true,
        expectedEnvironmentPairingRevision: host.pairing,
        beforeSend,
        wake: false
      }
    )
    beforeSend()
    return result
  }
  // The local machine answers over IPC, so its saves never wait behind remote reads.
  return host.id ? queuedConsent(send, reads, host.key) : send()
}

export function exclusion({ skip, consent }: Machine): Outcome | undefined {
  const locked = consent && consent.policy !== 'member'
  return skip ?? (consent === null ? 'unconfirmed' : locked ? 'managed' : undefined)
}

export function useConsentFleet(scope: SettingsHostScope) {
  const policy = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    agentCliPolicy(orcaProfileAuthStatus)
  )
  const visible = useAppStateViewActive()
  const environments = useAppStoreKey('runtimeEnvironments')
  // Wakes on every host status write but re-renders only when a field the fleet reads changes.
  const lastRemotes = useRef<Remote[]>([])
  const readRemotes = useCallback(() => {
    const statuses = readRuntimeStatuses()
    const next = environments.map(({ id }) => remote(id, statuses))
    const last = lastRemotes.current
    const changed = (r: Remote, i: number) =>
      r.key !== last[i].key || r.live !== last[i].live || r.capable !== last[i].capable
    if (next.length !== last.length || next.some(changed)) {
      lastRemotes.current = next
    }
    return lastRemotes.current
  }, [environments])
  const remotes = useSyncExternalStore(subscribeStatuses, readRemotes, readRemotes)
  const [cache, setCache] = useState(() => new Map<string, Consent | null>())
  // Other machines are read only once the all-machines control is opened.
  const [allRequested, setAllRequested] = useState(false)
  const reads = useRef<Reads>(null)
  useEffect(() => {
    const controller = new AbortController()
    reads.current = { controller, selected: '', requested: new Set() }
    return () => controller.abort()
  }, [visible, policy])
  const [batch, setBatch] = useState<{ mode: Mode; results: Result[]; total: number }>()
  const [local, setLocal] = useState<string>()
  const { hosts, aliases } = useMemo(
    () => consentMachines(environments, remotes, local),
    [environments, remotes, local]
  )
  const picked = aliases.get(agentCliUpdateHostKey(scope.target))
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const renames = getHostDisplayLabelOverrides({ hostSettingOverrides })
  const machines = hosts.map((host) => ({
    ...host,
    name:
      renames.get(host.id ? toRuntimeExecutionHostId(host.id) : LOCAL_EXECUTION_HOST_ID) ??
      host.name,
    consent: host.id && !local && cache.has('') ? null : cache.get(host.key)
  }))
  const current = scope.available ? machines.find((m) => m.key === picked?.key) : undefined
  const remember = useCallback(
    (host: Host, value: Consent | null) => {
      if (!host.id && value?.installationId) {
        setLocal(value.installationId)
      }
      setCache((old) => new Map(old).set(host.key, value))
      if (value?.effective === 'off') {
        const group =
          !host.id && !local
            ? consentMachines(environments, remotes, value.installationId).aliases
            : aliases
        const ids = [...group].filter(([, h]) => h.key === host.key).map(([id]) => id)
        useAppStore.getState().forgetAgentCliUpdateHosts(ids)
      }
    },
    [aliases, local, environments, remotes]
  )
  useEffect(() => {
    const group = reads.current
    if (!visible || !group) {
      return
    }
    group.selected = current?.key ?? ''
    for (const host of picked ? [picked, ...hosts] : hosts) {
      const cached = host.id && (!local || cache.has(host.key))
      const deferred = host.id && !allRequested && host.key !== picked?.key
      if (host.skip || cached || deferred || group.requested.has(host.key)) {
        continue
      }
      group.requested.add(host.key)
      void rpc(host, undefined, group)
        .catch(() => null)
        .then((value) => {
          if (!group.controller.signal.aborted) {
            remember(host, value)
          }
        })
    }
  }, [cache, current, hosts, picked, local, visible, remember, policy, allRequested])
  const saving = !!batch && batch.results.length < batch.total
  const save = (mode: Mode, targets = machines, retrying?: Map<string, Outcome>) => {
    if (saving) {
      return
    }
    setBatch({ mode, results: [], total: targets.length })
    void Promise.all(
      targets.map(async (machine) => {
        let { consent } = machine
        const reread = retrying?.get(machine.key) === 'unconfirmed'
        if (reread && !machine.skip && (!machine.id || local)) {
          consent = await rpc(machine).catch(() => null)
          remember(machine, consent)
        }
        let outcome = exclusion({ ...machine, consent })
        if (!outcome && consent) {
          if (mode === 'auto' && !consent.canAuto) {
            outcome = 'failed'
          } else if ((reread || consent.explicit) && consent.stored === mode) {
            outcome = 'unchanged'
          } else {
            const updated = await rpc(machine, { mode, expectedRevision: consent.revision }).catch(
              () => rpc(machine).catch(() => null)
            )
            remember(machine, updated)
            // Listed updates say whether Auto-update still has to be chosen.
            useAppStore.getState().recheckAgentCliUpdates(agentCliUpdateHostTarget(machine.id))
            outcome = !updated
              ? 'unconfirmed'
              : updated.explicit && updated.stored === mode
                ? 'saved'
                : 'failed'
          }
        }
        const result: Result = { machine, outcome: outcome ?? 'unconfirmed' }
        setBatch((prev) => prev && { ...prev, results: [...prev.results, result] })
      })
    )
  }
  const retry = () => {
    if (batch) {
      const outcomes = new Map(batch.results.map((r) => [r.machine.key, r.outcome]))
      const failed = machines.filter((m) =>
        ['failed', 'unconfirmed'].includes(outcomes.get(m.key) ?? '')
      )
      save(batch.mode, failed, outcomes)
    } else {
      const valid = new Map([...cache].filter(([key, v]) => v && (key || local)))
      for (const key of cache.keys()) {
        if (!valid.has(key)) {
          reads.current?.requested.delete(key)
        }
      }
      setCache(valid)
    }
  }
  return {
    current,
    machines,
    save,
    batch,
    saving,
    retry,
    multiple: environments.length > 0,
    allRequested,
    readAll: () => setAllRequested(true)
  }
}
