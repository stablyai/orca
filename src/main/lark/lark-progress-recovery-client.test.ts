import { afterEach, expect, it, vi } from 'vitest'
import { LarkRestClient } from './lark-rest-client'
import { LarkProgressRecovery } from './lark-progress-recovery'
import { registerClient } from './lark-native-progress'

const appId = 'cli_recovery_fixture'
const clients: LarkRestClient[] = []

function client(handler: (url: URL) => Response | Promise<Response>): LarkRestClient {
  const rest = new LarkRestClient({
    appId,
    appSecret: 'sec_fixture',
    region: 'feishu',
    fetchImpl: async (input) => {
      const url = new URL(String(input))
      if (url.pathname.includes('/tenant_access_token/')) {
        return Response.json({ code: 0, tenant_access_token: 'tok_fixture', expire: 7200 })
      }
      return handler(url)
    }
  })
  clients.push(rest)
  return rest
}

afterEach(() => {
  clients.splice(0).forEach((rest) => rest.nativeProgress.stop())
  vi.useRealTimers()
})

it('hands a late failed closure to the replacement after its connected scan skipped the live receipt', async () => {
  vi.useFakeTimers()
  const failed = Promise.withResolvers<Response>()
  const closing = Promise.withResolvers<void>()
  const recovery = new LarkProgressRecovery(() => {})
  const active = new Map<string, LarkRestClient>()
  const previous = client((url) => {
    if (url.pathname.includes('/complete/')) {
      closing.resolve()
      return failed.promise
    }
    return Response.json({ code: 0, data: { cot_id: 'ct_owned', message_id: 'om_owned' } })
  })
  registerClient(active, previous, recovery)
  const bubble = await previous.nativeProgress.create('oc_chat')
  const finish = previous.nativeProgress.finish(bubble.cotId, bubble.messageId, 'done')
  await closing.promise
  const completed: string[] = []
  const replacement = client((url) => {
    completed.push(`${url.pathname}${url.search}`)
    return Response.json({ code: 0 })
  })
  registerClient(active, replacement, recovery)
  replacement.nativeProgress.recover(recovery)
  await vi.advanceTimersByTimeAsync(0)
  failed.resolve(Response.json({ code: 503 }, { status: 503 }))
  await finish
  await vi.runOnlyPendingTimersAsync()
  expect(recovery.snapshot()).toEqual([])
  expect(completed).toEqual([
    '/open-apis/im/v1/message_cot/complete/ct_owned?message_id=om_owned&reason=done'
  ])
})

it('rescans a receipt released behind an active scan when its retry wake arrives before the scan ends', async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const scanning = Promise.withResolvers<void>()
  const completed: string[] = []
  let refuseOld = true
  const rest = client(async (url) => {
    const cot = url.pathname.split('/').at(-1)
    if (cot === 'ct_old' && refuseOld) {
      refuseOld = false
      return Response.json({ code: 503 }, { status: 503 })
    }
    if (cot === 'ct_first') {
      scanning.resolve()
      await first.promise
    } else if (cot === 'ct_second') {
      await second.promise
    }
    completed.push(`${url.pathname}${url.search}`)
    return Response.json({ code: 0 })
  })
  const recovery = new LarkProgressRecovery(() => {})
  recovery.opened(appId, 'ct_old', 'om_old')
  recovery.restore([
    { appId, cotId: 'ct_first', messageId: 'om_first', reason: 'error', createdAt: 1 },
    { appId, cotId: 'ct_second', messageId: 'om_second', reason: 'error', createdAt: 2 }
  ])
  rest.nativeProgress.recover(recovery)
  await scanning.promise
  await rest.nativeProgress.finish('ct_old', 'om_old', 'done')
  await vi.advanceTimersByTimeAsync(3000)
  first.resolve(Response.json({ code: 0 }))
  await vi.advanceTimersByTimeAsync(2000)
  second.resolve(Response.json({ code: 0 }))
  await vi.advanceTimersByTimeAsync(0)
  expect(recovery.snapshot()).toEqual([])
  expect(completed).toEqual([
    '/open-apis/im/v1/message_cot/complete/ct_first?message_id=om_first&reason=error',
    '/open-apis/im/v1/message_cot/complete/ct_second?message_id=om_second&reason=error',
    '/open-apis/im/v1/message_cot/complete/ct_old?message_id=om_old&reason=done'
  ])
})
