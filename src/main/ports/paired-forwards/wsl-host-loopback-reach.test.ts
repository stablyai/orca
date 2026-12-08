import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcadDeploymentLink } from '../../../shared/remote-runtime/host-catalog/runtime-environment-schemas'
import { wslHostPortAnswersOnLoopback } from './wsl-host-loopback-reach'

type Environment = { orcadDeployment?: OrcadDeploymentLink }

const servers: Server[] = []

function listen(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.destroy())
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      servers.push(server)
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : 0)
    })
  })
}

async function closedPort(): Promise<number> {
  const port = await listen()
  await new Promise((resolve) => servers.pop()!.close(resolve))
  return port
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
  )
})

const wslHost: Environment = {
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 2 }
}
const sshHost: Environment = {
  orcadDeployment: { sshTargetId: 'ssh-1', sshTargetGeneration: 1, localPort: 1, remotePort: 2 }
}

describe('wslHostPortAnswersOnLoopback', () => {
  it('reports a WSL host port that Windows loopback already reaches', async () => {
    const port = await listen()
    await expect(
      wslHostPortAnswersOnLoopback({
        port,
        platform: 'win32',
        loadEnvironment: async () => wslHost
      })
    ).resolves.toBe(true)
  })

  it('never reports a paired machine or SSH-deployed server, whose loopback is not this one', async () => {
    const port = await listen()
    for (const environment of [{}, sshHost] satisfies Environment[]) {
      await expect(
        wslHostPortAnswersOnLoopback({
          port,
          platform: 'win32',
          loadEnvironment: async () => environment
        })
      ).resolves.toBe(false)
    }
  })

  it('reports nothing when the port does not answer here, so a forward starts as before', async () => {
    const port = await closedPort()
    await expect(
      wslHostPortAnswersOnLoopback({
        port,
        platform: 'win32',
        loadEnvironment: async () => wslHost
      })
    ).resolves.toBe(false)
  })

  it('reports nothing off Windows or for an unknown host', async () => {
    const port = await listen()
    await expect(
      wslHostPortAnswersOnLoopback({
        port,
        platform: 'darwin',
        loadEnvironment: async () => wslHost
      })
    ).resolves.toBe(false)
    await expect(
      wslHostPortAnswersOnLoopback({
        port,
        platform: 'win32',
        loadEnvironment: () => Promise.reject(new Error('removed'))
      })
    ).resolves.toBe(false)
  })
})
