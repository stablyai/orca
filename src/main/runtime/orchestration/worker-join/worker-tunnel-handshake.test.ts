import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import {
  createChallenge,
  openHello,
  openReply,
  sealHello,
  sealReply
} from './worker-tunnel-handshake'

const coordinator = nacl.box.keyPair()
const coordinatorKey = Buffer.from(coordinator.publicKey).toString('base64')
const resume = { mode: 'resume' as const, environmentId: 'env-1', credential: 'cred' }

describe('worker tunnel handshake', () => {
  it('opens only for the pinned coordinator and the current challenge, and only that coordinator can answer', () => {
    const challenge = createChallenge()
    const hello = sealHello(coordinatorKey, challenge, resume)

    const opened = openHello(coordinator.secretKey, challenge, hello.message)
    expect(opened?.payload).toMatchObject(resume)
    // Replayed into a later connection: a new challenge refuses it.
    expect(openHello(coordinator.secretKey, createChallenge(), hello.message)).toBeNull()
    // Sealed to someone else's key: the coordinator cannot open it.
    expect(openHello(nacl.box.keyPair().secretKey, challenge, hello.message)).toBeNull()

    const reply = sealReply(coordinator.secretKey, opened!.workerKey, challenge, {
      t: 'welcome',
      environmentId: 'env-1'
    })
    expect(openReply(coordinatorKey, hello.secretKey, challenge, reply)).toMatchObject({
      t: 'welcome'
    })
    // A reply forged with another key is not the coordinator's.
    const impostor = nacl.box.keyPair()
    const forged = sealReply(impostor.secretKey, opened!.workerKey, challenge, {
      t: 'refused',
      code: 'join_installation_retired'
    })
    expect(openReply(coordinatorKey, hello.secretKey, challenge, forged)).toBeNull()
  })
})
