import { useCallback, useEffect, useRef, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  installWindowVisibilityInterval,
  isWindowVisible
} from '@/lib/window-activity/window-visibility-interval'
import type {
  DshGatewayStatus,
  DshLocalGateway
} from '../../../../../shared/settings/dsh-local-gateway'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

export function useDshGatewayStatus(gateway: DshLocalGateway | undefined, visible: boolean) {
  const enabled = gateway?.enabled === true && !isWebClientLocation()
  const key = enabled && visible ? JSON.stringify(gateway) : null
  const [reading, setReading] = useState<{
    key: string
    status: DshGatewayStatus
    updatedAt: number
  } | null>(null)
  const requestRef = useRef({ id: 0 })
  const refresh = useCallback(async (): Promise<void> => {
    if (!key) {
      return
    }
    const request = requestRef.current
    const id = ++request.id
    let status: DshGatewayStatus | null
    try {
      status = (await window.api.rateLimits.checkDshGateway?.()) ?? null
    } catch (error) {
      console.error('Could not check the DeepSeek Harness gateway', error)
      status = 'unreachable'
    }
    if (request.id === id && status) {
      setReading({ key, status, updatedAt: Date.now() })
    }
  }, [key])

  useEffect(() => {
    if (!key) {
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
  }, [key, refresh])

  const current = reading?.key === key ? reading : null
  const status = current?.status ?? 'checking'
  const snapshot: ProviderRateLimits | null =
    key && gateway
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
