import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { attachmentImageGrant, restoreAttachmentImageGrant } from '../jira/attachments/image-grants'
import { backendHttpClient } from './backend-http-client'

describe('backendHttpClient proxy routing and Jira grant recovery', () => {
  afterEach(() => {
    setNetworkProxySettingsSource(null)
  })

  it('routes requests through the configured HTTP proxy when set in network proxy settings', async () => {
    let proxyHits = 0
    let proxiedUrl = ''
    const proxyServer = createServer((req, res) => {
      proxyHits += 1
      proxiedUrl = req.url ?? ''
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ via: 'proxy' }))
    })
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
    try {
      const addr = proxyServer.address()
      const port = typeof addr === 'object' && addr !== null && 'port' in addr ? addr.port : 0
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl: `http://127.0.0.1:${port}`,
        httpProxyBypassRules: ''
      }))

      const response = await backendHttpClient.fetch('http://jira.example.test/rest/api/3/myself')
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ via: 'proxy' })
      expect(proxyHits).toBe(1)
      expect(proxiedUrl).toBe('http://jira.example.test/rest/api/3/myself')
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()))
    }
  })

  it('restores a non-expired Jira image grant snapshot and ignores expired snapshots', () => {
    const validRef = '11111111-1111-4111-8111-111111111111'
    const expiredRef = '22222222-2222-4222-8222-222222222222'
    restoreAttachmentImageGrant({
      reference: validRef,
      siteId: 'site-recovery',
      meta: { id: 'att-1', filename: 'a.png', mimeType: 'image/png', size: 12 },
      expiresAt: Date.now() + 60_000
    })
    restoreAttachmentImageGrant({
      reference: expiredRef,
      siteId: 'site-recovery',
      meta: { id: 'att-2', filename: 'b.png', mimeType: 'image/png', size: 12 },
      expiresAt: Date.now() - 1
    })

    expect(attachmentImageGrant(validRef)?.siteId).toBe('site-recovery')
    expect(attachmentImageGrant(expiredRef)).toBeNull()
  })
})
