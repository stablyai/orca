import AsyncStorage from '@react-native-async-storage/async-storage'
import * as z from 'zod'
import type { MobileListStyleEvent } from '../../../../src/shared/rpc-contract/host-management/mobile-list-style-event-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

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
// Events from before any computer connects (the intro's "shown" on an offline launch) wait here.
const pending: MobileListStyleEvent[] = []
const PENDING_LIMIT = 8
let usedReportedDay = ''
const USED_DAY_KEY = 'orca:homeListStyleUsedDay:v1'

function send(client: RpcClient, event: MobileListStyleEvent): void {
  // Older desktops refuse the method; telemetry must never surface an error.
  void recordListStyleEvent.request(client, event).catch(() => undefined)
}

export function reportHomeListStyleEvent(event: MobileListStyleEvent): void {
  if (reporter) {
    send(reporter, event)
  } else if (pending.length < PENDING_LIMIT) {
    pending.push(event)
  }
}

export function setHomeListStyleReporter(client: RpcClient | null): void {
  reporter = client
  if (client) {
    for (const event of pending.splice(0)) {
      send(client, event)
    }
  }
}

/** The day's "used" row, once a day across launches, so a phone that reconnects to another computer is not counted twice. */
export function reportHomeListStyleUsed(
  used: Omit<Extract<MobileListStyleEvent, { event: 'used' }>, 'event'>
): void {
  const day = new Date().toISOString().slice(0, 10)
  if (day === usedReportedDay) {
    return
  }
  usedReportedDay = day
  void AsyncStorage.getItem(USED_DAY_KEY)
    .then((stored) => {
      if (stored === day) {
        return
      }
      reportHomeListStyleEvent({ ...used, event: 'used' })
      return AsyncStorage.setItem(USED_DAY_KEY, day)
    })
    .catch(() => undefined)
}
