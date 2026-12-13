import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { shortDaemonSocketDir } from '../../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { refuseUnixSocketsIn } from '../../../daemon/endpoint/publication/testing/unix-socket-filesystem.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { readRuntimeMetadata } from './runtime-metadata'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { createRuntimeTransportMetadata } from './runtime-rpc-socket-metadata'
import { sendRequest } from './runtime-rpc-test-harness'

describe.skipIf(process.platform === 'win32')('runtime socket on an unsupported filesystem', () => {
  let directory = ''
  let server: OrcaRuntimeRpcServer | undefined

  afterEach(async () => {
    await server?.stop()
    vi.restoreAllMocks()
    if (directory) {
      rmSync(shortDaemonSocketDir(directory, process.getuid!()), { recursive: true, force: true })
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('publishes the actual fallback endpoint for authenticated runtime discovery and removes it on stop', async () => {
    directory = mkdtempSync(join(tmpdir(), 'fs-rpc-'))
    const runtime = new OrcaRuntimeService()
    const preferred = createRuntimeTransportMetadata(
      directory,
      process.pid,
      process.platform,
      runtime.getRuntimeId()
    ).endpoint
    expect(dirname(preferred)).toBe(directory)
    refuseUnixSocketsIn(directory)
    server = new OrcaRuntimeRpcServer({
      runtime,
      methods: STATUS_METHODS,
      userDataPath: directory,
      enableWebSocket: false
    })
    await server.start()
    const metadata = readRuntimeMetadata(directory)!
    const local = metadata.transports.find((transport) => transport.kind === 'unix')!
    expect(local.endpoint).toMatch(/^\/tmp\/\.orca-daemon-\d+\/[0-9a-f]{12}\/o-\d+-[\w-]+\.sock$/)
    expect(existsSync(preferred)).toBe(false)
    expect(lstatSync(dirname(local.endpoint)).mode & 0o777).toBe(0o700)
    expect(lstatSync(local.endpoint).mode & 0o777).toBe(0o600)
    await expect(
      sendRequest(local.endpoint, {
        id: 'status',
        method: 'status.get',
        params: { probe: true },
        authToken: metadata.authToken
      })
    ).resolves.toMatchObject({ ok: true, _meta: { runtimeId: runtime.getRuntimeId() } })
    await server.stop()
    expect(existsSync(local.endpoint)).toBe(false)
  })
})
