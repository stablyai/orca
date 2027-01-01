import { createHash, createHmac } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  RELAY_HOST_DATA_GENERATION_HEADER,
  RELAY_HOST_DATA_TICKET_HEADER
} from '@orca-cloud/relay-contract/control-messages'
import {
  buildHostProofMacInput,
  HOST_CHALLENGE_PLAINTEXT_DOMAIN
} from '@orca-cloud/relay-contract/host-proof-transcript'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import nacl from 'tweetnacl'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { loadRelayConfig } from '../config.js'
import type { RelayDatabase } from '../database/database.js'
import { openInMemoryRelayDatabase } from '../database/open-relay-database.js'
import { createRelayServer } from '../relay-server.js'

// Every field these peers read from any relay frame.
type Frame = {
  type: string
  challengeId: string
  ciphertextB64: string
  nonceB64: string
  relayEphemeralPublicKeyB64: string
  generation: number
  connId: string
  connTicket: string
}
type Peer = { socket: WebSocket; next: (type: string) => Promise<Frame> }

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function dial(url: string, headers: Record<string, string> = {}): Peer {
  const socket = new WebSocket(url, { headers, perMessageDeflate: false })
  const frames: Frame[] = []
  socket.on('message', (raw) => frames.push(JSON.parse(raw.toString())))
  socket.on('error', () => {})
  cleanups.push(() => socket.terminate())
  const next = (type: string): Promise<Frame> =>
    vi.waitFor(() => {
      const index = frames.findIndex((frame) => frame.type === type)
      if (index === -1) {
        throw new Error(`no ${type} frame`)
      }
      return frames.splice(index, 1)[0]!
    }, 5_000)
  return { socket, next }
}

function failing(database: RelayDatabase, broken: () => RegExp | null): RelayDatabase {
  const check = (sql: string): void => {
    if (broken()?.test(sql)) {
      throw new Error('injected database failure')
    }
  }
  return {
    dialect: database.dialect,
    query: async (sql, params) => (check(sql), await database.query(sql, params)),
    queryLocked: async (sql, params, options) => (
      check(sql),
      await database.queryLocked(sql, params, options)
    ),
    transaction: (operation, options) =>
      database.transaction((transaction) => operation(failing(transaction, broken)), options),
    close: () => database.close()
  }
}

async function startCell() {
  const { privateKey, publicKey } = await generateKeyPair('ES256')
  const jwk = { ...(await exportJWK(publicKey)), kid: 'key', alg: 'ES256', use: 'sig' }
  const jwks = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ keys: [jwk] }))
  }).listen(0, '127.0.0.1')
  await once(jwks, 'listening')
  cleanups.push(() => jwks.close())
  const issuer = `http://127.0.0.1:${(jwks.address() as AddressInfo).port}`
  const cellUrl = 'http://127.0.0.1:8080'
  const config = loadRelayConfig({
    ORCA_RELAY_PUBLIC_URL: cellUrl,
    ORCA_RELAY_CELL_URL: cellUrl,
    ORCA_RELAY_AUTH_ISSUER: issuer,
    ORCA_RELAY_JWKS_URL: issuer,
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: 'k'.repeat(32),
    ORCA_RELAY_ROLE: 'cell',
    ORCA_RELAY_CELL_ID: 'cell-1',
    ORCA_RELAY_CELL_CONNECTION_HARD_CAP: '600',
    ORCA_RELAY_CELL_CONNECTION_UNOBSERVED_BOUND: '10',
    ORCA_RELAY_ADMIN_AUDIENCE: 'https://admin.example.com',
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT: 'deploy@example.com'
  })
  let broken: RegExp | null = null
  const database = await openInMemoryRelayDatabase()
  cleanups.push(() => database.close())
  const relay = createRelayServer(
    config,
    failing(database, () => broken)
  )
  relay.server.listen(0, '127.0.0.1')
  await once(relay.server, 'listening')
  cleanups.push(() => relay.server.close())
  const origin = `ws://127.0.0.1:${(relay.server.address() as AddressInfo).port}`

  const keys = nacl.box.keyPair()
  const relayHostId = createHash('sha256').update(keys.publicKey).digest('base64url').slice(0, 16)
  const identity = { userId: 'user-1', relayHostId }
  await relay.assignments.reconcileCells([{ id: 'cell-1', url: cellUrl, capacityRequests: 100 }])
  const { assignmentEpoch } = await relay.assignments.assign(identity)
  const token = await new SignJWT({ purpose: 'host-control', prof: 'profile-1', relayHostId })
    .setProtectedHeader({ alg: 'ES256', kid: 'key' })
    .setSubject(identity.userId)
    .setIssuer(issuer)
    .setAudience('orca-relay')
    .setExpirationTime('5m')
    .sign(privateKey)

  const connectHost = async (): Promise<Peer & { generation: number }> => {
    const host = dial(`${origin}/v1/host/control`, { authorization: `Bearer ${token}` })
    await once(host.socket, 'open')
    const hostPublicKeyB64 = Buffer.from(keys.publicKey).toString('base64')
    const hello = { v: 1, relayHostId, assignmentEpoch, hostPublicKeyB64, appVersion: '1.0.0' }
    host.socket.send(JSON.stringify({ type: 'host-hello', ...hello }))
    const challenge = await host.next('host-challenge')
    const plaintext = nacl.box.open(
      Buffer.from(challenge.ciphertextB64, 'base64'),
      Buffer.from(challenge.nonceB64, 'base64'),
      Buffer.from(challenge.relayEphemeralPublicKeyB64, 'base64'),
      keys.secretKey
    )!
    const transcriptAt = HOST_CHALLENGE_PLAINTEXT_DOMAIN.length + 1 + 4
    const proofB64 = createHmac('sha256', plaintext.subarray(-32))
      .update(buildHostProofMacInput(plaintext.subarray(transcriptAt, -32)))
      .digest('base64')
    const { challengeId } = challenge
    host.socket.send(JSON.stringify({ type: 'host-challenge-ack', challengeId, proofB64 }))
    return { ...host, generation: (await host.next('host-hello-ack')).generation }
  }

  // What this cell counts against its limit, and what the shared database counts for it.
  const held = async () => {
    const counts = relay.connectionSnapshot()!
    const [cell] = await database.query('SELECT reserved_requests FROM relay_cells')
    return {
      open: counts.physicalConnections,
      upgrading: counts.inFlightConnections,
      reserved: counts.reservedConnectionUnits,
      databaseUnits: cell!.reserved_requests
    }
  }
  const releases: string[] = []
  const releaseActivity = relay.assignments.releaseActivity.bind(relay.assignments)
  relay.assignments.releaseActivity = async (owner, activityId) => {
    releases.push(activityId)
    return await releaseActivity(owner, activityId)
  }
  return {
    relay,
    origin,
    identity,
    connectHost,
    held,
    releases,
    breakDatabase: (sql: RegExp) => {
      broken = sql
    }
  }
}

type Cell = Awaited<ReturnType<typeof startCell>>
type Waiting = {
  cell: Cell
  phone: Peer
  attach: () => Peer
}

const basisWrite = /INSERT INTO relay_connection_bases/
const basisWriteAndInvites = /INSERT INTO relay_connection_bases|relay_invites/

const endings: Record<string, (waiting: Waiting) => Promise<unknown>> = {
  'the phone hangs up while waiting': async ({ phone }) => phone.socket.close(),
  'the phone hangs up after connecting': async ({ phone, attach }) => {
    attach()
    expect(await phone.next('relay-hello')).toMatchObject({ ok: true })
    phone.socket.close()
  },
  'the connection basis cannot be saved': async ({ cell, phone, attach }) => {
    cell.breakDatabase(basisWrite)
    attach()
    expect(await phone.next('relay-hello')).toMatchObject({ ok: false, code: 4429 })
  },
  'neither the basis nor the invite can be saved': async ({ cell, phone, attach }) => {
    cell.breakDatabase(basisWriteAndInvites)
    attach()
    expect(await phone.next('relay-hello')).toMatchObject({ ok: false, code: 4429 })
  },
  'a newer control replaces the host': async ({ cell }) => await cell.connectHost(),
  'the cell drains': async ({ cell }) => cell.relay.sessions.drain(0)
}

describe.each(['current', 'older'] as const)('capacity held for a phone (%s clients)', (era) => {
  it.each(Object.keys(endings))('is given back exactly once when %s', async (ending) => {
    const cell = await startCell()
    const host = await cell.connectHost()
    const invite = await cell.relay.store.createInvite(cell.identity, 'device-1')
    const before = await cell.held()
    expect(before).toEqual({ open: 1, upgrading: 0, reserved: 0, databaseUnits: 1 })

    // Older clients know only the first-frame auth; current ones authenticate on the upgrade.
    const open = (path: string, headers: Record<string, string>, firstFrame: object): Peer => {
      const peer = dial(`${cell.origin}${path}`, era === 'current' ? headers : {})
      if (era === 'older') {
        peer.socket.once('open', () => peer.socket.send(JSON.stringify(firstFrame)))
      }
      return peer
    }
    const credential = invite.inviteToken
    const phone = open(
      `/v1/connect/${cell.identity.relayHostId}`,
      { authorization: `Bearer ${credential}` },
      { type: 'relay-auth', v: 1, mode: 'connect', credential }
    )
    const { connId, connTicket } = await host.next('conn-open')
    expect(await cell.held()).toEqual({ open: 2, upgrading: 0, reserved: 1, databaseUnits: 2 })
    const { generation } = host
    const attach = (): Peer =>
      open(
        `/v1/host/data/${connId}`,
        {
          [RELAY_HOST_DATA_TICKET_HEADER]: connTicket,
          [RELAY_HOST_DATA_GENERATION_HEADER]: String(generation)
        },
        { type: 'host-data-auth', v: 1, connTicket, generation }
      )

    await endings[ending]!({ cell, phone, attach })
    // The relay ends each phone itself; none is left for the phone's own timeout to clean up.
    await vi.waitFor(() => expect(phone.socket.readyState).toBe(WebSocket.CLOSED), 5_000)
    const after = ending === 'the cell drains' ? { ...before, open: 0, databaseUnits: 0 } : before
    await vi.waitFor(async () => expect(await cell.held()).toEqual(after), 5_000)
    const phoneReleases = cell.releases.filter((id) => id.endsWith(connId))
    expect(phoneReleases).toEqual([...new Set(phoneReleases)])
  })
})

describe('per-host connection cap under concurrent admissions', () => {
  it('rejects excess concurrent phones with 4429 without acquiring extra activity leases', async () => {
    const cell = await startCell()
    const host = await cell.connectHost()
    const originalAcquire = cell.relay.assignments.acquireActivity.bind(cell.relay.assignments)
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    let acquireCalls = 0
    cell.relay.assignments.acquireActivity = async (owner, input) => {
      acquireCalls += 1
      await gate
      return await originalAcquire(owner, input)
    }

    const invites = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        cell.relay.store.createInvite(cell.identity, `device-${index + 1}`)
      )
    )
    const closedCodes: number[] = []
    const phones = invites.map((invite) => {
      const peer = dial(`${cell.origin}/v1/connect/${cell.identity.relayHostId}`, {
        authorization: `Bearer ${invite.inviteToken}`
      })
      peer.socket.once('close', (code) => closedCodes.push(code))
      return peer
    })

    await vi.waitFor(() => {
      expect(acquireCalls).toBe(8)
      expect(closedCodes).toHaveLength(4)
    }, 5_000)
    expect(closedCodes).toEqual([4429, 4429, 4429, 4429])

    releaseGate()
    const opened: string[] = []
    for (let i = 0; i < 8; i++) {
      opened.push((await host.next('conn-open')).connId)
    }
    expect(new Set(opened).size).toBe(8)
    expect(acquireCalls).toBe(8)

    // Closing one waiting phone frees its slot so a new dial is admitted.
    const openPhone = phones.find((phone) => phone.socket.readyState === WebSocket.OPEN)!
    openPhone.socket.close()
    await vi.waitFor(() => expect(closedCodes).toHaveLength(5), 5_000)
    const replacementInvite = await cell.relay.store.createInvite(cell.identity, 'device-13')
    const replacement = dial(`${cell.origin}/v1/connect/${cell.identity.relayHostId}`, {
      authorization: `Bearer ${replacementInvite.inviteToken}`
    })
    expect((await host.next('conn-open')).connId).toBeTruthy()
    expect(replacement.socket.readyState).toBe(WebSocket.OPEN)
  })

  it('releases reserved slots when activity acquisition fails or a phone hangs up mid-wait', async () => {
    const cell = await startCell()
    const host = await cell.connectHost()
    const originalAcquire = cell.relay.assignments.acquireActivity.bind(cell.relay.assignments)
    let failRemaining = 8
    cell.relay.assignments.acquireActivity = async (owner, input) => {
      if (failRemaining > 0) {
        failRemaining -= 1
        throw new Error('injected activity failure')
      }
      return await originalAcquire(owner, input)
    }

    const failingInvites = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        cell.relay.store.createInvite(cell.identity, `fail-device-${index + 1}`)
      )
    )
    const failedCodes: number[] = []
    for (const invite of failingInvites) {
      const peer = dial(`${cell.origin}/v1/connect/${cell.identity.relayHostId}`, {
        authorization: `Bearer ${invite.inviteToken}`
      })
      peer.socket.once('close', (code) => failedCodes.push(code))
    }
    await vi.waitFor(() => expect(failedCodes).toHaveLength(8), 5_000)
    expect(failedCodes).toEqual(Array(8).fill(4429))

    // One phone disconnects mid-acquireActivity; its slot must also be released.
    let releaseAbandonedGate!: () => void
    let enteredAbandoned = false
    const abandonedGate = new Promise<void>((resolve) => {
      releaseAbandonedGate = resolve
    })
    cell.relay.assignments.acquireActivity = async (owner, input) => {
      if (!enteredAbandoned) {
        enteredAbandoned = true
        await abandonedGate
      }
      return await originalAcquire(owner, input)
    }
    const abandonedInvite = await cell.relay.store.createInvite(cell.identity, 'abandoned-device')
    const abandonedPhone = dial(`${cell.origin}/v1/connect/${cell.identity.relayHostId}`, {
      authorization: `Bearer ${abandonedInvite.inviteToken}`
    })
    await vi.waitFor(() => expect(enteredAbandoned).toBe(true), 5_000)
    abandonedPhone.socket.close()
    await vi.waitFor(() => expect(abandonedPhone.socket.readyState).toBe(WebSocket.CLOSED), 5_000)
    releaseAbandonedGate()

    // All 8 slots should be available again after the failures and abandoned wait.
    cell.relay.assignments.acquireActivity = originalAcquire
    const retryInvites = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        cell.relay.store.createInvite(cell.identity, `retry-device-${index + 1}`)
      )
    )
    for (const invite of retryInvites) {
      dial(`${cell.origin}/v1/connect/${cell.identity.relayHostId}`, {
        authorization: `Bearer ${invite.inviteToken}`
      })
    }
    const opened: string[] = []
    for (let i = 0; i < 8; i++) {
      opened.push((await host.next('conn-open')).connId)
    }
    expect(new Set(opened).size).toBe(8)
  })
})
