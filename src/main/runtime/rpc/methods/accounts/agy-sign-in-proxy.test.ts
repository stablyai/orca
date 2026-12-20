import { createServer } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { setDefaultProxySessionResolver } from '../../../../network/electron-default-proxy-session'
import {
  ANTIGRAVITY_SIGN_IN_CONFLICTING_SYSTEM_PROXY_ERROR,
  ANTIGRAVITY_SIGN_IN_UNSUPPORTED_SYSTEM_PROXY_ERROR,
  resolveAgySignInProxyEnv
} from './agy-sign-in-proxy'

async function reserveClosedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('expected TCP port')
  }
  const { port } = addr
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function startListeningServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer((socket) => socket.destroy())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('expected TCP port')
  }
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

afterEach(() => {
  setDefaultProxySessionResolver(null)
})

it('probes PAC failover entries before spawn so dead proxies fall over to a live backup or DIRECT', async () => {
  const deadPort = await reserveClosedPort()
  const live = await startListeningServer()
  try {
    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => `PROXY 127.0.0.1:${deadPort}; PROXY 127.0.0.1:${live.port}; DIRECT`,
      setProxy: vi.fn(async () => {})
    }))
    const withBackup = await resolveAgySignInProxyEnv(
      { PATH: '/usr/bin' },
      {},
      new AbortController().signal,
      'win32'
    )
    expect(withBackup.proxyFallbackReason).toBeUndefined()
    expect(withBackup.env).toMatchObject({
      HTTPS_PROXY: `http://127.0.0.1:${live.port}`,
      HTTP_PROXY: `http://127.0.0.1:${live.port}`,
      NO_PROXY: 'localhost,127.0.0.1,::1'
    })

    setDefaultProxySessionResolver(() => ({
      resolveProxy: async () => `PROXY 127.0.0.1:${deadPort}; DIRECT`,
      setProxy: vi.fn(async () => {})
    }))
    const baseEnv = { PATH: '/usr/bin' }
    const directFallback = await resolveAgySignInProxyEnv(
      baseEnv,
      {},
      new AbortController().signal,
      'win32'
    )
    expect(directFallback.env).toBe(baseEnv)
    expect(directFallback.proxyFallbackReason).toBeUndefined()
  } finally {
    await live.close()
  }
})

it('keeps base env unproxied on unsupported or conflicting OS proxies while attaching the diagnostic reason', async () => {
  const baseEnv = { PATH: '/usr/bin' }
  setDefaultProxySessionResolver(() => ({
    resolveProxy: async () => 'SOCKS 127.0.0.1:1080',
    setProxy: vi.fn(async () => {})
  }))
  const unsupported = await resolveAgySignInProxyEnv(baseEnv, {}, new AbortController().signal)
  expect(unsupported).toEqual({
    env: baseEnv,
    proxyFallbackReason: ANTIGRAVITY_SIGN_IN_UNSUPPORTED_SYSTEM_PROXY_ERROR
  })

  setDefaultProxySessionResolver(() => ({
    resolveProxy: async (url) =>
      url.includes('oauth2') ? 'PROXY 127.0.0.1:7897' : 'PROXY 127.0.0.1:7898',
    setProxy: vi.fn(async () => {})
  }))
  const conflicting = await resolveAgySignInProxyEnv(baseEnv, {}, new AbortController().signal)
  expect(conflicting).toEqual({
    env: baseEnv,
    proxyFallbackReason: ANTIGRAVITY_SIGN_IN_CONFLICTING_SYSTEM_PROXY_ERROR
  })
})

it('preserves an explicit empty HTTPS_PROXY opt-out against both Settings and OS system proxies', async () => {
  const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7897')
  setDefaultProxySessionResolver(() => ({ resolveProxy, setProxy: vi.fn(async () => {}) }))

  const optOutEnv = { PATH: '/usr/bin', HTTPS_PROXY: '' }
  const result = await resolveAgySignInProxyEnv(
    optOutEnv,
    { httpProxyUrl: 'http://proxy.corp:8080' },
    new AbortController().signal,
    'win32'
  )
  expect(result).toEqual({ env: optOutEnv })
  expect(resolveProxy).not.toHaveBeenCalled()
})
