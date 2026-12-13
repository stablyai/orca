import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BunAotRuntimeStatus } from '../../shared/runtime/bun-aot-runtime-contract'
import { setInstalledBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import { setMainHttpClient } from '../network/http-client'
import { resolveBunAotTarget } from './bun-aot-runtime-download'
import { BunAotRuntimeManager } from './bun-aot-runtime-manager'

const RUNTIME_PAYLOAD = '#!/bin/sh\necho ok\n'
const RUNTIME_SHA256 = createHash('sha256').update(RUNTIME_PAYLOAD).digest('hex')
const APP_VERSION = '1.4.304'

function expectedInstallPath(userDataPath: string): string {
  const binaryName = process.platform === 'win32' ? 'orca-runtime.exe' : 'orca-runtime'
  return join(userDataPath, 'runtime', 'bun-aot', APP_VERSION, binaryName)
}

function setFailingHttpClient(status: number): void {
  setMainHttpClient({
    fetch: () => Promise.resolve(new Response(null, { status })),
    proxySession: () => null
  })
}

function setSucceedingHttpClient(): void {
  setMainHttpClient({
    fetch: (url) => {
      if (url.endsWith('.sha256')) {
        return Promise.resolve(new Response(`${RUNTIME_SHA256}  orca-runtime\n`, { status: 200 }))
      }
      return Promise.resolve(
        new Response(RUNTIME_PAYLOAD, {
          status: 200,
          headers: { 'content-length': String(Buffer.byteLength(RUNTIME_PAYLOAD)) }
        })
      )
    },
    proxySession: () => null
  })
}

describe.runIf(resolveBunAotTarget() !== null)('BunAotRuntimeManager install error state', () => {
  const dirs: string[] = []

  afterEach(async () => {
    setMainHttpClient(null)
    setInstalledBunAotRuntimePath(null)
    vi.unstubAllEnvs()
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })

  it('preserves install errors across getStatus polls until ready, cancel, remove, or next install', async () => {
    vi.stubEnv('ORCA_BUN_AOT_RUNTIME_URL', '')
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-manager-test-'))
    dirs.push(userDataPath)
    const installPath = expectedInstallPath(userDataPath)
    const manager = new BunAotRuntimeManager(userDataPath, APP_VERSION)
    const observed: BunAotRuntimeStatus[] = []
    const unsubscribe = manager.subscribe((status) => observed.push({ ...status }))
    try {
      setFailingHttpClient(503)
      const failed = await manager.install()
      expect(failed.state).toBe('error')
      expect(failed.error).toBe('HTTP 503 downloading Bun AOT runtime.')

      const polled = await manager.getStatus()
      expect(polled.state).toBe('error')
      expect(polled.error).toBe('HTTP 503 downloading Bun AOT runtime.')
      expect(polled.binaryPath).toBeNull()
      expect(observed.at(-1)).toMatchObject({
        state: 'error',
        error: 'HTTP 503 downloading Bun AOT runtime.'
      })

      setSucceedingHttpClient()
      const retried = await manager.install()
      expect(retried.state).toBe('ready')
      expect(retried.error).toBeNull()
      expect(retried.binaryPath).toBe(installPath)

      const removedReady = await manager.remove()
      expect(removedReady.state).toBe('not-installed')
      expect(removedReady.error).toBeNull()
      expect(removedReady.binaryPath).toBeNull()

      setFailingHttpClient(404)
      expect((await manager.install()).state).toBe('error')
      const removedError = await manager.remove()
      expect(removedError.state).toBe('not-installed')
      expect(removedError.error).toBeNull()
      expect((await manager.getStatus()).state).toBe('not-installed')

      expect((await manager.install()).state).toBe('error')
      const cancelled = manager.cancel()
      expect(cancelled.state).toBe('not-installed')
      expect(cancelled.error).toBeNull()
      expect((await manager.getStatus()).state).toBe('not-installed')

      expect((await manager.install()).state).toBe('error')
      await mkdir(dirname(installPath), { recursive: true })
      await writeFile(installPath, RUNTIME_PAYLOAD)
      const recovered = await manager.getStatus()
      expect(recovered.state).toBe('ready')
      expect(recovered.error).toBeNull()
      expect(recovered.binaryPath).toBe(installPath)
    } finally {
      unsubscribe()
    }
  })
})
