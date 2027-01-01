import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HostProjectProxyStore, type ProjectProxyCodec } from './host-project-proxy-store'

const fakeCodec: ProjectProxyCodec = {
  seal: async (plainText) => Buffer.from(`sealed:${plainText}`).toString('base64'),
  unseal: (cipherText) => {
    const decoded = Buffer.from(cipherText, 'base64').toString('utf8')
    if (!decoded.startsWith('sealed:')) {
      throw new Error('not sealed by this codec')
    }
    return decoded.slice('sealed:'.length)
  }
}

describe('HostProjectProxyStore', () => {
  let dir: string
  let filePath: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-project-proxy-'))
    filePath = path.join(dir, 'project-proxy-settings.json')
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('returns null for projects without an override', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    await expect(store.get('proj_a')).resolves.toBeNull()
  })

  it('seals the proxy URL on disk and reads it back', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    const saved = await store.set('proj_a', {
      httpProxyUrl: 'http://user:pass@proxy.example.com:8080',
      httpProxyBypassRules: 'localhost, *.internal'
    })
    expect(saved).toEqual({
      httpProxyUrl: 'http://user:pass@proxy.example.com:8080',
      httpProxyBypassRules: 'localhost;*.internal'
    })
    const raw = await fs.readFile(filePath, 'utf8')
    expect(raw).not.toContain('proxy.example.com')
    expect(raw).not.toContain('user:pass')
    expect(JSON.parse(raw).proxies.proj_a.httpProxyBypassRules).toBe('localhost;*.internal')

    await expect(store.get('proj_a')).resolves.toEqual(saved)
    await expect(store.get('proj_b')).resolves.toBeNull()
  })

  it('keeps proxies for other projects when one is cleared', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    await store.set('proj_a', { httpProxyUrl: 'http://a.example.com:8080' })
    await store.set('proj_b', { httpProxyUrl: 'socks5://b.example.com:1080' })

    await expect(
      store.set('proj_a', { httpProxyUrl: '', httpProxyBypassRules: 'ignored' })
    ).resolves.toBeNull()
    await expect(store.get('proj_a')).resolves.toBeNull()
    await expect(store.get('proj_b')).resolves.toEqual({
      httpProxyUrl: 'socks5://b.example.com:1080',
      httpProxyBypassRules: ''
    })
  })

  it('rejects invalid URLs without touching the saved value', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    await store.set('proj_a', { httpProxyUrl: 'http://a.example.com:8080' })

    await expect(store.set('proj_a', { httpProxyUrl: 'ftp://a.example.com' })).rejects.toThrow(
      /Use an http, https, socks, socks4, or socks5 proxy URL/
    )
    await expect(store.get('proj_a')).resolves.toEqual({
      httpProxyUrl: 'http://a.example.com:8080',
      httpProxyBypassRules: ''
    })
  })

  it('treats a corrupt file as unset', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    await fs.writeFile(filePath, 'not json')
    await expect(store.get('proj_a')).resolves.toBeNull()
  })

  it('surfaces a saved entry that cannot be decrypted instead of reporting unset', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    await fs.writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        proxies: {
          proj_a: { sealedProxyUrl: 'bm90LXNlYWxlZA==', httpProxyBypassRules: '', updatedAt: 1 }
        }
      })
    )
    await expect(store.get('proj_a')).rejects.toThrow(/could not be decrypted/)
  })

  it('propagates read failures instead of replacing saved settings', async () => {
    const store = new HostProjectProxyStore(filePath, fakeCodec)
    // 目录路径读取会失败（EISDIR），模拟文件暂时无法读取。
    await fs.mkdir(filePath)
    await expect(store.get('proj_a')).rejects.toThrow()
    await expect(
      store.set('proj_a', { httpProxyUrl: 'http://a.example.com:8080' })
    ).rejects.toThrow()
  })
})
