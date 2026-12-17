import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { readRuntimeMetadata } from './runtime-metadata'
import { DesktopRuntimeRpcServer } from './runtime-rpc-desktop'
import { sendRequest } from './runtime-rpc-test-harness'

function desktop(userDataPath: string) {
  return new DesktopRuntimeRpcServer(
    { runtime: new OrcaRuntimeService(), userDataPath, enableWebSocket: true, wsPort: 0 },
    null,
    () => {}
  )
}

it('adds one listener to the authenticated local session and restores a saved grant on restart', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  let server = desktop(path)
  try {
    await server.start()
    const { authToken, transports } = readRuntimeMetadata(path)!
    expect(transports).toHaveLength(1)
    const endpoint = transports[0]!.endpoint
    const request = { id: 'list', method: 'pairing.listDevices', params: null }
    expect(await sendRequest(endpoint, { ...request, authToken: 'wrong' })).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' }
    })
    expect(server.current).toBeUndefined()

    const results = await Promise.all([
      sendRequest(endpoint, { ...request, authToken }),
      sendRequest(endpoint, {
        id: 'offer',
        method: 'pairing.createOffer',
        authToken,
        params: { scope: 'runtime', address: '127.0.0.1' }
      })
    ])
    expect(results).toMatchObject([{ ok: true }, { ok: true, result: { available: true } }])
    expect(readRuntimeMetadata(path)).toMatchObject({
      authToken,
      transports: [transports[0], { kind: 'websocket' }]
    })

    await server.stop()
    server = desktop(path)
    await server.start()
    expect(server.current?.getBoundWebSocketHost()).toBe('127.0.0.1')
    expect(server.current?.getDeviceRegistry()?.listDevices()).toHaveLength(1)
  } finally {
    await server.stop()
    await rm(path, { recursive: true, force: true })
  }
})

it('fences a queued pairing request when a local-only session stops', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-rpc-'))
  const server = desktop(path)
  try {
    await server.start()
    const pending = server.pairing()
    await Promise.all([server.stop(), expect(pending).rejects.toThrow('stopping')])
    expect(server.current).toBeUndefined()
    expect(readRuntimeMetadata(path)?.transports).toHaveLength(1)
  } finally {
    await rm(path, { recursive: true, force: true })
  }
})
