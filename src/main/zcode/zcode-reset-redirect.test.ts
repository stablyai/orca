import { expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fetchZcodeResetCredits,
  requestZcodeResetOpportunity,
  redeemZcodeResetCredit
} from './zcode-reset-credits'

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Missing synthetic endpoint address')
  }
  return `http://127.0.0.1:${address.port}`
}

it('never forwards reset credentials through an HTTP redirect', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-reset-redirect-'))
  const path = join(dir, 'credentials.json')
  await writeFile(
    path,
    JSON.stringify({
      zcodejwttoken: 'synthetic-business-token',
      'oauth:bigmodel:access_token': 'synthetic-plan-token',
      'oauth:bigmodel:user_info': JSON.stringify({ id: 'synthetic-account' }),
      'oauth:active_provider': 'bigmodel'
    })
  )
  let forwarded = 0
  let redirect = false
  const sink = createServer((_request, response) => {
    forwarded++
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ code: 200, data: { available_five_hour_resets: [] } }))
  })
  const target = await listen(sink)
  const source = createServer((_request, response) => {
    if (redirect) {
      response.writeHead(307, { location: `${target}/redirected` })
      response.end()
      return
    }
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ code: 200, data: { available_five_hour_resets: [] } }))
  })
  try {
    const origin = await listen(source)
    const nativeFetch = globalThis.fetch
    vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.origin !== 'https://open.bigmodel.cn') {
        throw new Error('Unexpected reset endpoint')
      }
      return nativeFetch(`${origin}${url.pathname}`, init)
    })
    const options = {
      credentialStorePath: path,
      host: {
        home: dir,
        platform: 'linux' as const,
        username: 'synthetic',
        env: {}
      }
    }
    await expect(fetchZcodeResetCredits(options)).resolves.toMatchObject({ availableCount: 0 })
    redirect = true
    await expect(fetchZcodeResetCredits(options)).resolves.toBeNull()
    await expect(
      requestZcodeResetOpportunity({
        credentialStorePath: path,
        credentialHost: options.host,
        idempotencyKey: 'synthetic-opportunity'
      })
    ).rejects.toThrow()
    await expect(
      redeemZcodeResetCredit({
        credentialStorePath: path,
        credentialHost: options.host,
        idempotencyKey: 'synthetic-redemption',
        resetType: 'FIVE_HOUR'
      })
    ).rejects.toThrow()
    expect(forwarded).toBe(0)
  } finally {
    vi.unstubAllGlobals()
    await Promise.all(
      [source, sink].map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
    )
    await rm(dir, { recursive: true, force: true })
  }
})
