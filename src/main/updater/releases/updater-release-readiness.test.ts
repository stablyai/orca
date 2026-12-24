import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { requests, proxySession } = vi.hoisted(() => {
  const requests: { url: string; request: EventEmitter }[] = []
  const proxySession = { resolveProxy: async () => 'DIRECT', setProxy: async () => {} }
  return { requests, proxySession }
})
vi.mock('electron', () => ({
  net: {
    request: (options: { url: string }) => {
      const request = Object.assign(new EventEmitter(), { abort: () => {}, end: () => {} })
      requests.push({ url: options.url, request })
      return request
    }
  }
}))
vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ proxySession: () => proxySession })
}))

import { setElectronProxyCredentialsForSession } from '../../network/electron-proxy-credentials'
import { requestReleaseHead } from './updater-release-readiness'

const MANIFEST_URL = 'https://github.com/stablyai/orca/releases/download/v1.4.300/latest-linux.yml'

describe('updater release HEAD probe proxy login', () => {
  beforeEach(() => {
    requests.length = 0
    setElectronProxyCredentialsForSession(proxySession, {
      host: 'proxy.example',
      port: 8080,
      username: 'alice',
      password: 'secret'
    })
  })
  afterEach(() => {
    setElectronProxyCredentialsForSession(proxySession, null)
  })

  it('answers a proxy auth challenge on the asset HEAD probe', async () => {
    const probe = requestReleaseHead(MANIFEST_URL, 'manual')
    const head = requests.at(-1)
    expect(head?.url).toBe(MANIFEST_URL)

    const answers: { username?: string; password?: string }[] = []
    const challenge = (): void => {
      head?.request.emit(
        'login',
        { isProxy: true, scheme: 'basic', host: 'proxy.example', port: 8080, realm: 'corp' },
        (username?: string, password?: string) => {
          answers.push({ username, password })
        }
      )
    }
    challenge()
    challenge()
    head?.request.emit('response', { statusCode: 404 })
    await expect(probe).resolves.toEqual({ statusCode: 404 })

    expect(answers).toEqual([
      { username: 'alice', password: 'secret' },
      { username: undefined, password: undefined }
    ])
  })
})
