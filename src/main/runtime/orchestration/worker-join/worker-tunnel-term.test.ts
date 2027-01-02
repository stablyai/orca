import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { challengeMessage, createChallenge, openHello, sealReply } from './worker-tunnel-handshake'
import { readWorkerJoinedState, writeWorkerJoinedState } from './worker-join-state'
import { WorkerTunnelClient } from './worker-tunnel-client'

const coordinator = nacl.box.keyPair()

/** A coordinator that accepts every hello under `epoch`; resolves when the worker hangs up. */
async function coordinatorOfTerm(
  epoch: number
): Promise<{ port: number; hungUp: Promise<void>; server: WebSocketServer }> {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise((resolve) => server.once('listening', resolve))
  const hungUp = new Promise<void>((resolve) => {
    server.on('connection', (ws) => {
      const challenge = createChallenge()
      ws.send(challengeMessage(challenge))
      ws.once('message', (data) => {
        const hello = openHello(coordinator.secretKey, challenge, String(data))
        ws.send(
          sealReply(coordinator.secretKey, hello!.workerKey, challenge, { t: 'accepted', epoch })
        )
      })
      ws.once('close', () => resolve())
    })
  })
  const address = server.address()
  return { port: typeof address === 'object' && address ? address.port : 0, hungUp, server }
}

describe('joined worker coordinator term', () => {
  const cleanup: (() => Promise<void> | void)[] = []
  afterEach(async () => {
    for (const step of cleanup.splice(0).toReversed()) {
      await step()
    }
  })

  async function resumedWorker(port: number, seenEpoch: number): Promise<string> {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-worker-term-'))
    cleanup.push(() => rm(userDataPath, { recursive: true, force: true }))
    const state = {
      v: 1 as const,
      coordinator: {
        addresses: ['127.0.0.1'],
        port,
        publicKeyB64: Buffer.from(coordinator.publicKey).toString('base64')
      },
      environmentId: 'env-1',
      credential: 'cred',
      joinedAt: '2026-01-01T00:00:00.000Z',
      coordinatorEpoch: seenEpoch
    }
    await writeWorkerJoinedState(userDataPath, state)
    const client = new WorkerTunnelClient(
      { mode: 'resume', state },
      {
        host: {
          userDataPath,
          keypair: () => null,
          boundEndpoint: () => null,
          ensureNetworkExposure: async () => {},
          pairingAddress: () => null,
          createCoordinatorPairingCode: () => null,
          keepOnlyDevice: () => {}
        },
        installationId: async () => 'install-1',
        log: () => {}
      }
    )
    cleanup.push(() => client.stop())
    client.start()
    return userDataPath
  }

  it('hangs up on a coordinator of an older term than one it saw', async () => {
    const { port, hungUp, server } = await coordinatorOfTerm(2)
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const userDataPath = await resumedWorker(port, 3)

    await hungUp
    expect((await readWorkerJoinedState(userDataPath))?.coordinatorEpoch).toBe(3)
  })

  it('records a newer term', async () => {
    const { port, server } = await coordinatorOfTerm(5)
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const userDataPath = await resumedWorker(port, 3)

    await expect
      .poll(async () => (await readWorkerJoinedState(userDataPath))?.coordinatorEpoch)
      .toBe(5)
  })
})
