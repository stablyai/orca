import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOpenCodeRequestSession } from './opencode-go-request-session'

const fakeSession = vi.hoisted(() => ({
  clearStorageData: vi.fn(async () => {}),
  cookies: { set: vi.fn(async () => {}) },
  setProxy: vi.fn(async () => {}),
  closeAllConnections: vi.fn(async () => {}),
  resolveProxy: vi.fn(async () => 'DIRECT'),
  setCertificateVerifyProc: vi.fn()
}))

vi.mock('../../../network/http-client', () => ({
  requirePartitionSession: () => fakeSession
}))

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('createOpenCodeRequestSession environment proxy', () => {
  it('reuses an applied environment proxy instead of resetting it on every request', async () => {
    for (const name of ['https_proxy', 'http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY']) {
      vi.stubEnv(name, '')
    }
    vi.stubEnv('no_proxy', '')
    vi.stubEnv('NO_PROXY', '')
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.test:8080')

    await createOpenCodeRequestSession([], undefined)
    await createOpenCodeRequestSession([], undefined)

    expect(fakeSession.setProxy).toHaveBeenCalledTimes(1)
    expect(fakeSession.setProxy).toHaveBeenCalledWith({
      mode: 'fixed_servers',
      proxyRules: 'http://proxy.test:8080'
    })
    expect(fakeSession.closeAllConnections).toHaveBeenCalledTimes(1)
  })
})
