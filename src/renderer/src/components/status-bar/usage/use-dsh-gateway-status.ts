import { useCallback, useEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import {
  dshGatewayConfigKey,
  type DshGatewayCheck,
  type DshLocalGateway
} from '../../../../../shared/settings/dsh-local-gateway'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function useDshGatewayStatus(gateway: DshLocalGateway | undefined, visible: boolean) {
  const enabled = gateway?.enabled === true && !isWebClientLocation()
  const configKey = enabled && visible ? dshGatewayConfigKey(gateway) : null
  const [reading, setReading] = useState<(DshGatewayCheck & { updatedAt: number }) | null>(null)
  const requestRef = useRef({ id: 0 })
  const refresh = useCallback(async (): Promise<void> => {
    if (!configKey) {
      return
    }
    const request = requestRef.current
    const id = ++request.id
    let result: DshGatewayCheck | null
    try {
      result = (await window.api.rateLimits.checkDshGateway?.()) ?? null
    } catch (error) {
      console.error('Could not check the DeepSeek Harness gateway', error)
      result = { configKey, status: 'unreachable' }
    }
    if (request.id === id) {
      setReading(result?.configKey === configKey ? { ...result, updatedAt: Date.now() } : null)
    }
  }, [configKey])

  useEffect(() => {
    if (!configKey) {
      setReading(null)
      return
    }
    if (!isWindowVisible()) {
      void refresh()
    }
    const request = requestRef.current
    const stop = installWindowVisibilityInterval({
      run: () => void refresh(),
      intervalMs: 60_000,
      slowWhileUnfocused: true
    })
    return () => {
      request.id++
      stop()
    }
  }, [configKey, refresh])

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
          status: status === 'checking' ? 'fetching' : status === 'connected' ? 'ok' : 'error',
          usageMetadata: { dshGateway: { model: gateway.model, status } }
        }
      : null
  return { enabled, snapshot, refresh }
}
