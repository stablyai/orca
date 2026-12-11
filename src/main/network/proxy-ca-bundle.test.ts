import type * as fsPromises from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProxyCaTempDir, createProxyCaTestPki } from './__fixtures__/proxy-ca-fixtures'
import { isResolvedProxyMatchingConfigured, loadProxyCaBundle } from './proxy-ca-bundle'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const pki = createProxyCaTestPki()
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = createProxyCaTempDir('orca-proxy-ca-bundle-')
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('loadProxyCaBundle', () => {
  it('rejects a bundle of unmatched BEGIN markers in linear time', async () => {
    const caPath = join(makeTempDir(), 'unterminated.pem')
    writeFileSync(caPath, '-----BEGIN CERTIFICATE-----\n'.repeat(35_000))
    const started = performance.now()
    const result = await loadProxyCaBundle(caPath)
    const elapsedMs = performance.now() - started
    expect(result.bundle).toBeNull()
    expect(result.error).toBe('Proxy CA bundle contains no PEM certificates.')
    expect(elapsedMs).toBeLessThan(200)
  })

  it('pairs each certificate with its nearest END marker and skips other PEM blocks', async () => {
    const caPath = join(makeTempDir(), 'mixed.pem')
    writeFileSync(caPath, `${pki.proxyCa.cert}\n${pki.proxyCa.key}\n${pki.unrelatedCa.cert}\n`)
    const result = await loadProxyCaBundle(caPath)
    expect(result.error).toBeNull()
    expect(result.bundle?.pemBlocks).toHaveLength(2)
    expect(result.bundle?.pemBlocks.every((block) => !block.includes('PRIVATE KEY'))).toBe(true)
  })

  it('does not cache a transient read failure as an invalid bundle', async () => {
    const caPath = join(makeTempDir(), 'locked.pem')
    writeFileSync(caPath, pki.proxyCa.cert)
    vi.mocked(readFile).mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' })
    )

    const first = await loadProxyCaBundle(caPath)
    expect(first.bundle).toBeNull()
    expect(first.error).toBe('Proxy CA bundle could not be read.')

    const second = await loadProxyCaBundle(caPath)
    expect(second.error).toBeNull()
    expect(second.bundle?.anchors).toHaveLength(1)
  })
})

describe('isResolvedProxyMatchingConfigured explicit ports', () => {
  it('keeps an explicit :80 instead of substituting the scheme default port', () => {
    expect(isResolvedProxyMatchingConfigured('HTTPS proxy.corp:443', 'https://proxy.corp:80')).toBe(
      false
    )
    expect(isResolvedProxyMatchingConfigured('HTTPS proxy.corp:80', 'https://proxy.corp:80')).toBe(
      true
    )
    expect(
      isResolvedProxyMatchingConfigured('SOCKS5 proxy.corp:80', 'socks5://proxy.corp:1080')
    ).toBe(false)
  })

  it('still applies default ports when none is given', () => {
    expect(isResolvedProxyMatchingConfigured('PROXY p:80', 'http://p')).toBe(true)
    expect(isResolvedProxyMatchingConfigured('HTTPS p:443', 'https://p')).toBe(true)
    expect(isResolvedProxyMatchingConfigured('SOCKS5 P:1080', 'socks5://p')).toBe(true)
    expect(isResolvedProxyMatchingConfigured('PROXY [::1]:8080', 'http://[::1]:8080')).toBe(true)
  })

  it('rejects directives that carry a path', () => {
    expect(isResolvedProxyMatchingConfigured('PROXY p:8080/x', 'http://p:8080')).toBe(false)
  })
})
