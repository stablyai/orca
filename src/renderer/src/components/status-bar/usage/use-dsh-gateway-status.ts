import { useCallback, useEffect, useRef, useState } from 'react'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import {
  DSH_GATEWAY_KEY_ENV,
  dshGatewayConfigKey,
  dshGatewayInheritsShellKey,
  type DshGatewayCheck
} from '#shared/settings/dsh-local-gateway'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'

const POLL_INTERVAL_MS = 60_000

function providerStatus(
  status: DshGatewayCheck['status'] | 'checking'
): ProviderRateLimits['status'] {
  switch (status) {
    case 'checking':
      return 'fetching'
    case 'connected':
      return 'ok'
    case 'manual':
      return 'unavailable'
    case 'model-missing':
    case 'unauthorized':
    case 'unreachable':
    case 'unverified':
      return 'error'
  }
}

export function useDshGatewayStatus(settings: GlobalSettings | null, visible: boolean) {
  const gateway = settings?.dshLocalGateway
  const agentEnv = settings?.agentDefaultEnv?.dsh
  const enabled = gateway?.enabled === true && !isWebClientLocation()
  const configKey = enabled && visible ? dshGatewayConfigKey(gateway) : null
  // Restart the check on a key-only edit without including credentials in the IPC identity.
  const override =
    configKey && agentEnv
      ? readEnvironmentVariable(agentEnv, DSH_GATEWAY_KEY_ENV, getRendererAppPlatform())
      : undefined
  const inheritsKey =
    !!configKey &&
    override === undefined &&
    dshGatewayInheritsShellKey(settings, getRendererAppPlatform())
  const [reading, setReading] = useState<(DshGatewayCheck & { updatedAt: number }) | null>(null)
  const requestRef = useRef({ id: 0, nextPoll: 0 })
  const check = useCallback(
    async (manual = false): Promise<void> => {
      if (!configKey) {
        return
      }
      const request = requestRef.current
      if (!manual && Date.now() < request.nextPoll) {
        return
      }
      if (manual) {
        // The confirmation dialog can stay open for longer than a polling interval.
        request.nextPoll = Infinity
      }
      const id = ++request.id
      let result: DshGatewayCheck | null
      try {
        result =
          (await window.api.rateLimits.checkDshGateway?.(manual ? configKey : undefined)) ?? null
      } catch (error) {
        console.error('Could not check the DeepSeek Harness gateway', error)
        result = { configKey, status: 'unreachable' }
      }
      if (request.id === id) {
        const updatedAt = Date.now()
        if (manual) {
          request.nextPoll = updatedAt + POLL_INTERVAL_MS
        }
        setReading(result?.configKey === configKey ? { ...result, updatedAt } : null)
      }
    },
    [configKey]
  )

  useEffect(() => {
    setReading(null)
    if (!configKey) {
      return
    }
    const request = requestRef.current
    request.nextPoll = 0
    if (!isWindowVisible()) {
      void check()
    }
    const stop = installWindowVisibilityInterval({
      run: () => void check(),
      intervalMs: POLL_INTERVAL_MS,
      slowWhileUnfocused: true
    })
    return () => {
      request.id++
      stop()
    }
  }, [configKey, override, inheritsKey, check])

  const current = reading?.configKey === configKey ? reading : null
  const status = current?.status ?? 'checking'
  const snapshot: ProviderRateLimits | null =
    configKey && gateway
      ? {
          provider: 'deepseek',
          session: null,
          weekly: null,
          error: null,
          updatedAt: current?.updatedAt ?? 0,
          status: providerStatus(status),
          usageMetadata: { dshGateway: { model: gateway.model, status } }
        }
      : null
  return { enabled, snapshot, refresh: () => check(true) }
}
