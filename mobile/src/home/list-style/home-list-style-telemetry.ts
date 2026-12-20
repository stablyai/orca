import { useEffect } from 'react'
import * as z from 'zod'
import type { MobileListStyleEvent } from '../../../../src/shared/rpc-contract/host-management/mobile-list-style-event-params'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { getHomeListStyleState, isHomeListStyleResolved } from './home-list-style'

// The phone sends no telemetry itself; its paired desktop records these under its own consent.
const recordListStyleEvent = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'diagnostics.mobile-list-style-event',
    method: 'diagnostics.recordMobileListStyle',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('mobile-list-style-event', z.unknown())
  })
)

// One desktop only, so a phone paired with two is never counted twice.
let reporter: RpcClient | null = null
let usedReportedDay = ''

export function reportHomeListStyleEvent(event: MobileListStyleEvent): void {
  const client = reporter
  if (!client) {
    return
  }
  // Older desktops refuse the method; telemetry must never surface an error.
  void recordListStyleEvent.request(client, event).catch(() => undefined)
}

/** Picks the first connected computer as the reporter and sends the day's "used" row once. */
export function useHomeListStyleTelemetry(
  clients: readonly { hostId: string; client: RpcClient; state: ConnectionState }[],
  active: boolean
): void {
  const connected = clients.find((entry) => entry.state === 'connected')?.client ?? null
  useEffect(() => {
    reporter = connected
  }, [connected])
  useEffect(() => {
    if (!active || !connected || !isHomeListStyleResolved()) {
      return
    }
    const day = new Date().toISOString().slice(0, 10)
    if (day === usedReportedDay) {
      return
    }
    usedReportedDay = day
    const { style, cohort } = getHomeListStyleState()
    reportHomeListStyleEvent({ event: 'used', style, cohort })
  }, [active, connected])
}
