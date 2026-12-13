import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isRuntimeStatusCompatible } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import {
  agentCliUpdateHostKey,
  agentCliUpdateHostTarget
} from '@/store/slices/runtime-host-updates/agent-cli-update-check-scope'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import type {
  AgentCliPolicy,
  AgentCliUpdateMode as Mode
} from '../../../../../shared/updater/agent-cli-update-mode'
import type { AppState } from '@/store/types'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'

type Consent = {
  revision: string
  explicit: boolean
  stored: Mode
  effective: Mode
  policy: AgentCliPolicy
  canAuto: boolean
  installationId?: string
}
type Host = { id: string; name: string; key: string; pairing?: number; skip?: 'offline' | 'older' }
type Machine = Host & { consent?: Consent | null }
type Outcome = 'saved' | 'unchanged' | 'offline' | 'older' | 'managed' | 'failed' | 'unconfirmed'
type Result = { machine: Machine; outcome: Outcome }
const slots = new PrioritySemaphore(4)

type Reads = { controller: AbortController; selected: string; pending: Set<string> }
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

function remote(id: string, statuses: RuntimeStatuses) {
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
  return {
    installation,
    key,
    live,
    pairing,
    capable:
      status?.capabilities?.includes('agent-cli-consent.v1') && isRuntimeStatusCompatible(status)
  }
}

function consentMachines(
  environments: AppState['runtimeEnvironments'],
  statuses: RuntimeStatuses,
  local?: string
) {
  const hosts = new Map<string, Host>()
  const aliases = new Map<string, Host>()
  const own = { id: '', key: '', name: translateLocalExecutionHostLabel() }
  hosts.set(local || '', own)
  aliases.set('', own)
  for (const { id, name, pairingRevision, createdAt } of environments) {
    const { installation, key, pairing, live, capable } = remote(id, statuses)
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
    if (host.id) {
      const now = remote(host.id, readRuntimeStatuses())
      if (!now.live || !now.capable || now.key !== host.key) {
        throw new Error('CLI host changed')
      }
    }
  }
  return queuedConsent(
    async () => {
      beforeSend()
      const result = await callRuntimeRpc<Consent>(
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
    },
    reads,
    host.key
  )
}

export function exclusion({ skip, consent }: Machine): Outcome | undefined {
  const locked = consent && consent.policy !== 'member'
  return skip ?? (consent === null ? 'unconfirmed' : locked ? 'managed' : undefined)
}

export function useConsentFleet(scope: SettingsHostScope) {
  const visible = useAppStateViewActive()
  const environments = useAppStore((s) => s.runtimeEnvironments)
  const statuses = useRuntimeStatusByEnvironmentId()
  const [cache, setCache] = useState(() => new Map<string, Consent | null>())

  const reads = useRef<Reads>(null)
  useEffect(() => {
    const controller = new AbortController()
    reads.current = { controller, selected: '', pending: new Set() }
    return () => controller.abort()
  }, [visible])
  const [batch, setBatch] = useState<{ mode: Mode; results: Result[]; total: number }>()
  const local = cache.get('')?.installationId
  const selected = agentCliUpdateHostKey(scope.target)
  const { hosts, aliases } = useMemo(
    () => consentMachines(environments, statuses, local),
    [environments, statuses, local]
  )
  const picked = aliases.get(selected)
  const machines = hosts.map((host) => ({
    ...host,
    consent: host.id && !local && cache.has('') ? null : cache.get(host.key)
  }))
  const current = scope.available ? machines.find((m) => m.key === picked?.key) : undefined
  const remember = useCallback(
    (host: Host, value: Consent | null) => {
      setCache((old) => new Map(old).set(host.key, value))
      if (value?.effective === 'off') {
        const ids = [...aliases].filter(([, h]) => h.key === host.key).map(([id]) => id)
        useAppStore.getState().forgetAgentCliUpdateHosts(ids)
      }
    },
    [aliases]
  )
  useEffect(() => {
    const group = reads.current
    if (!visible || !group) {
      return
    }
    group.selected = current?.key ?? ''
    for (const host of picked ? [picked, ...hosts] : hosts) {
      if (host.skip || (host.id && !local) || cache.has(host.key) || group.pending.has(host.key)) {
        continue
      }
      group.pending.add(host.key)
      void rpc(host, undefined, group)
        .catch(() => null)
        .then((value) => {
          group.pending.delete(host.key)
          if (!group.controller.signal.aborted) {
            remember(host, value)
          }
        })
    }
  }, [cache, current, hosts, picked, local, visible, remember])
  const saving = !!batch && batch.results.length < batch.total
  const save = (mode: Mode, targets = machines) => {
    if (saving) {
      return
    }
    setBatch({ mode, results: [], total: targets.length })
    void Promise.all(
      targets.map(async (machine) => {
        const { consent } = machine
        let outcome = exclusion(machine)
        if (!outcome && consent) {
          if (mode === 'auto' && !consent.canAuto) {
            outcome = 'failed'
          } else if (consent.explicit && consent.stored === mode) {
            outcome = 'unchanged'
          } else {
            const updated = await rpc(machine, { mode, expectedRevision: consent.revision }).catch(
              () => rpc(machine).catch(() => null)
            )
            remember(machine, updated && { ...updated, installationId: consent.installationId })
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
    const failed = batch?.results.filter((r) => r.outcome === 'failed').map((r) => r.machine.key)
    if (batch && failed?.length) {
      save(
        batch.mode,
        machines.filter((m) => failed.includes(m.key) && !exclusion(m))
      )
    } else {
      setCache((old) => new Map([...old].filter(([key, v]) => v && (key || v.installationId))))
      setBatch(undefined)
    }
  }
  return { current, machines, save, batch, saving, retry, multiple: environments.length > 0 }
}
