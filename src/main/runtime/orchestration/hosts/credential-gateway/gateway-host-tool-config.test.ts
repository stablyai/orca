import { request } from 'node:http'
import { createServer } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const material = {
  certPath: '/nonexistent/cert.pem',
  keyPath: '/nonexistent/key.pem',
  caPath: '/nonexistent/ca.pem',
  gatewayUrl: 'https://gateway.test:7443/'
}

vi.mock('./gateway-client-store', () => ({
  gatewayClientMaterial: async () => material,
  writeGatewayClientFile: async () => '/nonexistent/npmrc'
}))
vi.mock('../../../../git/command-runner/git-environment/credential-gateway-git-rewrites', () => ({
  setGatewayGitRewrites: () => {}
}))

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const address = probe.address()
  if (!address || typeof address === 'string') {
    throw new Error('probe server has no TCP address')
  }
  const { port } = address
  await new Promise((resolve) => probe.close(resolve))
  return port
}

function statusAt(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path: '/anthropic/v1/messages' }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
      .on('error', reject)
      .end()
  })
}

/** A freshly started Orca on the host: no forwarder until startup applies the host's gateway. */
async function restartedHost() {
  vi.resetModules()
  const forwarder = await import('../../../../credential-gateway/credential-gateway-host-forwarder')
  forwarder.installGatewayClientMaterial(async () => material)
  return import('./gateway-host-tool-config')
}

describe('applyGatewayGitToHostProcess', () => {
  let port: number
  beforeEach(async () => {
    port = await freePort()
    vi.stubEnv('ORCA_CREDENTIAL_GATEWAY_FORWARDER_PORT', String(port))
    material.gatewayUrl = 'https://gateway.test:7443/'
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('brings the forwarder back on its fixed port for agents that outlived a restart', async () => {
    const { applyGatewayGitToHostProcess } = await restartedHost()
    await expect(statusAt(port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })

    await expect(applyGatewayGitToHostProcess()).resolves.toBe(true)

    // Answered by the forwarder itself (no readable client certificate here), not refused.
    expect(await statusAt(port)).toBe(503)
  })

  it('keeps serving when the coordinator gives a new gateway address', async () => {
    const { applyGatewayGitToHostProcess } = await restartedHost()
    await applyGatewayGitToHostProcess()
    material.gatewayUrl = 'https://gateway.test:8443/'

    await expect(applyGatewayGitToHostProcess()).resolves.toBe(true)
    expect(await statusAt(port)).toBe(503)
  })

  it('fails closed when another process holds the port', async () => {
    const squatter = createServer()
    await new Promise<void>((resolve) => squatter.listen(port, '127.0.0.1', resolve))
    try {
      const { applyGatewayGitToHostProcess } = await restartedHost()
      // No other port: agents already running name this one.
      await expect(applyGatewayGitToHostProcess()).rejects.toBeInstanceOf(Error)
    } finally {
      await new Promise((resolve) => squatter.close(resolve))
    }
  })
})
