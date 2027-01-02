import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { collectBundle } from '../observability/bundle'
import { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { createBalanceService } from './balance'

vi.mock('../minimax/minimax-cookie-store', () => ({ hasMiniMaxSessionCookie: async () => false }))
vi.mock('../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))
vi.mock('../deepseek/deepseek-api-key-store', () => ({ hasDeepSeekApiKey: async () => true }))

it('keeps local amounts and credentials out of usage stream snapshots, failure logs and collected trace bundles', async () => {
  const marker = 'KIMI_ISOLATION_PRIVATE_MARKER'
  const amount = 938475.23
  const rateLimits = new RateLimitService()
  const before = await rateLimits.getStateForAccountStream()
  const traces: string[] = []
  const capture = (...args: unknown[]) => {
    traces.push(args.map(String).join(' '))
  }
  const spies = [
    vi.spyOn(console, 'warn').mockImplementation(capture),
    vi.spyOn(console, 'error').mockImplementation(capture),
    vi.spyOn(console, 'log').mockImplementation(capture),
    vi.spyOn(console, 'info').mockImplementation(capture)
  ]
  const traceFilePath = join(await mkdtemp(join(tmpdir(), 'kimi-trace-')), 'test.ndjson')
  try {
    let calls = 0
    const service = createBalanceService(
      { read: async () => ({ key: marker, automatic: false }), replace: async () => {} },
      {
        fetch: async () => {
          if (++calls === 1) {
            return Response.json({
              status: true,
              code: 0,
              data: { cash_balance: amount, voucher_balance: 0, available_balance: amount }
            })
          }
          if (calls === 2) {
            throw new Error(marker)
          }
          return new Response(marker, { status: 403 })
        },
        proxySession: () => null
      },
      (...args: unknown[]) => {
        traces.push(JSON.stringify(args))
      }
    )
    const { preferenceRevision } = await service.read()
    expect((await service.refresh(true, preferenceRevision)).entry?.total).toBe(amount)
    const snapshot = await rateLimits.getStateForAccountStream()
    expect(snapshot).toEqual(before)
    expect(snapshot.rateLimits.deepseekApiKeyConfigured).toBe(true)
    expect((await service.refresh(true, preferenceRevision)).error).toBe('network')
    expect((await service.refresh(true, preferenceRevision)).error).toBe('forbidden')
    await writeFile(
      traceFilePath,
      traces.map((message) => JSON.stringify({ name: 'local-test', message })).join('\n')
    )
    const bundle = collectBundle({
      traceFilePath,
      maxFiles: 1,
      appVersion: 'test',
      platform: 'test',
      arch: 'test',
      osRelease: 'test',
      orcaChannel: 'dev'
    })
    expect(bundle.spanCount).toBeGreaterThan(0)
    for (const data of [JSON.stringify(snapshot), traces.join('\n'), bundle.payload]) {
      expect(data).not.toContain(marker)
      expect(data).not.toContain(String(amount))
      expect(data).not.toContain('kimiApi')
    }
  } finally {
    for (const spy of spies) {
      spy.mockRestore()
    }
  }
})
