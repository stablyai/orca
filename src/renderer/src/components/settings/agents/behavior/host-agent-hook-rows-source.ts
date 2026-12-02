import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useWindowActive } from '@/lib/window-activity/use-window-active'
import { useAppStore } from '@/store/index'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { subscribeHostAgentLaunchSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isAgentHookTarget,
  type AgentHookConsent
} from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { filterEnabledTuiAgents } from '../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { installFailure, type AgentHookRowsSource } from './agent-hook-rows-sources'

const HOST_HOOKS_TIMEOUT_MS = 15_000

type HostHookSettings = {
  enabled: boolean
  consent: AgentHookConsent
  disabled: HostSettingsReply['disabledTuiAgents']
}

const readHostHookSettings = (settings: HostSettingsReply): HostHookSettings => ({
  enabled: settings.agentStatusHooksEnabled !== false,
  consent: settings.agentHookConsent ?? {},
  disabled: settings.disabledTuiAgents
})

type HostHookStatuses = { statuses: AgentHookInstallStatus[]; sharedWithDesktop?: boolean }

// An install can find the CLI, load a login shell's PATH and probe versions on the host first.
const HOST_HOOKS_DECIDE_TIMEOUT_MS = 180_000

type HostHooksTarget = { environmentId: string; pairingRevision: number }

/** Fenced to the pairing the rows were opened for, so a re-paired machine never gets the old one's answer. */
function callHostHooks<T>(
  host: HostHooksTarget,
  method: string,
  params?: unknown,
  timeoutMs = HOST_HOOKS_TIMEOUT_MS
): Promise<T> {
  return callRuntimeRpc<T>(
    { kind: 'environment', environmentId: host.environmentId },
    method,
    params,
    {
      timeoutMs,
      expectedEnvironmentPairingRevision: host.pairingRevision
    }
  )
}

function unreachableStatuses(
  agents: readonly AgentHookTarget[],
  detail: string
): AgentHookInstallStatus[] {
  return agents.map((agent) => ({
    agent,
    state: 'error',
    configPath: '',
    managedHooksPresent: false,
    detail
  }))
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * A paired host: its detected CLIs and configs on disk, answered by the host's own consent service
 * (the card's install, rollback and removal), so hooks change there, never on this computer.
 * Mount it keyed by host so one host's reads never land in another's rows.
 */
export function useHostAgentHookRows(
  environmentId: string,
  pairingRevision: number,
  updateFailedMessage: string
): AgentHookRowsSource {
  const host = useMemo(() => ({ environmentId, pairingRevision }), [environmentId, pairingRevision])
  const { setting, retry: retrySettings } = useServerSettingValue({
    environmentId,
    read: readHostHookSettings,
    updateFailedMessage
  })
  const detected = useAppStore((state) => state.runtimeDetectedAgentIds[environmentId] ?? null)
  const ensureRuntimeDetectedAgents = useAppStore((state) => state.ensureRuntimeDetectedAgents)
  // 'hidden': a host from before these RPCs, or a WSL server whose hooks this desktop's rows own.
  const [statuses, setStatuses] = useState<
    AgentHookInstallStatus[] | 'hidden' | { failed: string } | null
  >(null)
  const hidden = statuses === 'hidden'
  // A reconnect rechecks support, while refocus only refreshes hosts that own these rows.
  const windowActive = useWindowActive(!hidden)
  const ready = setting.state === 'ready' ? setting.value : null
  const settingsFailed = setting.state === 'error'
  // Host availability and answers may change between reads of the shared settings snapshot.
  const [answered, setAnswered] = useState<{ base: HostHookSettings; consent: AgentHookConsent }>()
  const [liveAvailability, setLiveAvailability] = useState<{
    base: HostHookSettings
    enabled: boolean
    disabled: HostHookSettings['disabled']
  }>()
  const consent = answered && answered.base === ready ? answered.consent : ready?.consent
  const availability = liveAvailability?.base === ready ? liveAvailability : ready
  const statusRequest = useRef(0)
  const refresh = useCallback(() => {
    const request = ++statusRequest.current
    // The host answers after any hook update it already started, which can take as long as an install.
    void callHostHooks<HostHookStatuses>(
      host,
      'agentHooks.statuses',
      undefined,
      HOST_HOOKS_DECIDE_TIMEOUT_MS
    ).then(
      (result) => {
        if (request === statusRequest.current) {
          setStatuses(result.sharedWithDesktop ? 'hidden' : result.statuses)
        }
      },
      (error: unknown) => {
        if (request !== statusRequest.current) {
          return
        }
        setStatuses(
          error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
            ? 'hidden'
            : { failed: errorText(error) }
        )
      }
    )
  }, [host])
  useEffect(() => {
    void ensureRuntimeDetectedAgents(environmentId).catch(() => {})
  }, [ensureRuntimeDetectedAgents, environmentId])
  // Once the host's settings load, and whenever they are re-read (e.g. after a reconnect).
  useEffect(() => {
    if (ready?.enabled) {
      refresh()
    }
  }, [ready, refresh])
  // Re-reads the host's answers and availability, even when its switch is off.
  const reloadRequest = useRef(0)
  const reload = useCallback(() => {
    if (!ready || hidden) {
      return
    }
    const request = ++reloadRequest.current
    void callHostHooks<{ settings: HostSettingsReply }>(host, 'settings.get').then(
      (result) => {
        if (request !== reloadRequest.current) {
          return
        }
        const latest = readHostHookSettings(result.settings)
        setLiveAvailability({ base: ready, enabled: latest.enabled, disabled: latest.disabled })
        setAnswered({ base: ready, consent: latest.consent })
        if (latest.enabled) {
          refresh()
        }
      },
      () => {}
    )
  }, [hidden, host, ready, refresh])
  // Turning an agent on or off above changes which rows exist; the host reconciles its hooks too.
  useEffect(() => {
    if (hidden) {
      return
    }
    return subscribeHostAgentLaunchSettings((owner, mutation) => {
      if (owner.environmentId === environmentId && mutation.type === 'availability') {
        reload()
      }
    })
  }, [environmentId, hidden, reload])
  // The first report is the window as it opened, which the settings load above already covers.
  const previousActive = useRef<boolean | null>(null)
  useEffect(() => {
    if (hidden) {
      previousActive.current = null
      return
    }
    if (windowActive && previousActive.current === false) {
      if (settingsFailed) {
        retrySettings()
      } else {
        reload()
      }
    }
    if (windowActive || previousActive.current !== null) {
      previousActive.current = windowActive
    }
  }, [hidden, reload, retrySettings, settingsFailed, windowActive])
  const agents =
    availability?.enabled && !hidden && detected
      ? filterEnabledTuiAgents(detected, availability.disabled).filter(isAgentHookTarget)
      : null
  return {
    agents,
    // The host reads every config its own CLIs use.
    onDisk: detected,
    consent,
    statuses:
      statuses === 'hidden'
        ? null
        : statuses && 'failed' in statuses
          ? unreachableStatuses(agents ?? [], statuses.failed)
          : statuses,
    refresh,
    decide: async (agent, decision) => {
      let failure: string | null
      try {
        const result = await callHostHooks<{ statuses: AgentHookInstallStatus[] }>(
          host,
          'agentHooks.decide',
          { agent, decision },
          HOST_HOOKS_DECIDE_TIMEOUT_MS
        )
        failure = installFailure(result.statuses, agent, decision)
        const next = { ...consent }
        // The host keeps a grant only where the install worked.
        if (failure !== null && decision === 'granted') {
          delete next[agent]
        } else {
          next[agent] = decision
        }
        if (ready) {
          setAnswered({ base: ready, consent: next })
        }
      } catch (error) {
        failure = errorText(error)
      }
      // Disk is the truth after any answer: a failed removal still shows Installed.
      refresh()
      return failure
    }
  }
}
