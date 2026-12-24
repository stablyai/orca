import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { type Cleanups, listen } from '../network/node-env-proxy-fetch.test-fixture'
import { checkDshGateway } from './check-dsh-gateway'

const cleanups: Cleanups = []
afterEach(async () => {
  vi.unstubAllEnvs()
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

it('sends an HTTP gateway key only for a manual check of the displayed route', async () => {
  const received: (string | undefined)[] = []
  const port = await listen(
    createServer((req, res) => {
      received.push(req.headers.authorization)
      res.end(JSON.stringify({ data: [{ id: 'test' }] }))
    }),
    cleanups
  )
  const settings = getDefaultSettings(tmpdir())
  settings.agentDefaultEnv = { dsh: { ORCA_DSH_GATEWAY_API_KEY: 'gateway-test-only' } }
  settings.dshLocalGateway = {
    enabled: true,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    api: 'openai-completions',
    model: 'test'
  }
  const check = (manualConfigKey?: string) => checkDshGateway(() => settings, manualConfigKey)
  const first = await check()
  expect(first?.status).toBe('manual')
  expect(received).toEqual([])
  expect((await check(first?.configKey))?.status).toBe('connected')
  expect(received).toEqual(['Bearer gateway-test-only'])

  const pending = check(first?.configKey)
  settings.dshLocalGateway.baseUrl = `http://127.0.0.1:${port}/other`
  expect(await pending).toBeNull()
  expect((await check(first?.configKey))?.status).toBe('manual')
  expect(received).toEqual(['Bearer gateway-test-only'])

  vi.stubEnv('ORCA_DSH_GATEWAY_API_KEY', 'inherited-test-key')
  settings.agentDefaultEnv = { dsh: { ORCA_DSH_GATEWAY_API_KEY: '' } }
  expect((await check())?.status).toBe('connected')
  expect(received).toEqual(['Bearer gateway-test-only', undefined])
})
