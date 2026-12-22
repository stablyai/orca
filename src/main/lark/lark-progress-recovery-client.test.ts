import { afterEach, expect, it, vi } from 'vitest'
import { LarkRestClient } from './lark-rest-client'
import { LarkProgressRecovery } from './lark-progress-recovery'
import { registerClient } from './lark-native-progress'

const appId = 'cli_recovery_fixture'
const clients: LarkRestClient[] = []

function client(
  handler: (url: URL) => Response | Promise<Response>,
  appSecret = 'sec_fixture'
): LarkRestClient {
  const rest = new LarkRestClient({
    appId,
    appSecret,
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

it.each([
  { status: 503, scan: false, early: false },
  { status: 401, scan: false, early: false },
  { status: 401, scan: true, early: false },
  { status: 401, scan: false, early: true },
  { status: 401, scan: true, early: true }
])(
  'hands a retired client failure to its replacement: $status, scan=$scan',
  async ({ status, scan, early }) => {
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
    let finish: Promise<void> | undefined
    if (scan) {
      recovery.restore([
        { appId, cotId: 'ct_owned', messageId: 'om_owned', reason: 'done', createdAt: 1 }
      ])
      previous.nativeProgress.recover(recovery)
    } else {
      const bubble = await previous.nativeProgress.create('oc_chat')
      finish = previous.nativeProgress.finish(bubble.cotId, bubble.messageId, 'done')
    }
    await closing.promise
    if (early) {
      failed.resolve(Response.json({ code: status }, { status }))
      await finish
      await vi.advanceTimersByTimeAsync(0)
      expect(recovery.snapshot().map((entry) => entry.cotId)).toEqual(['ct_owned'])
    }
    const completed: string[] = []
    const replacement = client((url) => {
      completed.push(`${url.pathname}${url.search}`)
      return Response.json({ code: 0 })
    }, 'sec_rotated')
    registerClient(active, replacement, recovery)
    replacement.nativeProgress.recover(recovery)
    await vi.advanceTimersByTimeAsync(0)
    failed.resolve(Response.json({ code: status }, { status }))
    await finish
    await vi.advanceTimersByTimeAsync(0)
    await vi.runOnlyPendingTimersAsync()
    expect(recovery.snapshot()).toEqual([])
    expect(completed).toEqual([
      '/open-apis/im/v1/message_cot/complete/ct_owned?message_id=om_owned&reason=done'
    ])
  }
)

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

it.each([
  { status: 404, scan: false },
  { status: 404, scan: true }
])(
  'cleans up an active client permanent refusal: $status, scan=$scan',
  async ({ status, scan }) => {
    vi.useFakeTimers()
    const recovery = new LarkProgressRecovery(() => {})
    const rest = client(() => Response.json({ code: status }, { status }))
    rest.nativeProgress.attach(recovery)
    if (scan) {
      recovery.restore([
        { appId, cotId: 'ct_missing', messageId: 'om_missing', reason: 'done', createdAt: 1 }
      ])
      rest.nativeProgress.recover(recovery)
      await vi.advanceTimersByTimeAsync(0)
    } else {
      recovery.opened(appId, 'ct_missing', 'om_missing')
      await rest.nativeProgress.finish('ct_missing', 'om_missing', 'done')
    }
    expect(recovery.snapshot()).toEqual([])
  }
)

it('retains an in-flight receipt when more than fifty other bubbles open', async () => {
  const recovery = new LarkProgressRecovery(() => {})
  recovery.restore([
    { appId, cotId: 'ct_busy', messageId: 'om_busy', reason: 'done', createdAt: 1 }
  ])
  const blocked = Promise.withResolvers<void>()
  const retry = recovery.retry(appId, async () => blocked.promise)
  for (let index = 0; index < 51; index++) {
    recovery.opened(appId, `ct_live_${index}`, `om_live_${index}`)
  }
  expect(recovery.snapshot().some((entry) => entry.cotId === 'ct_busy')).toBe(true)
  blocked.reject(new Error('offline'))
  await retry
  const closed: string[] = []
  await recovery.retry(appId, async (id) => {
    closed.push(id)
  })
  expect(closed).toEqual(['ct_busy'])
})
