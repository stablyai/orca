import { createPublicKey, verify } from 'node:crypto'
import type { Socket } from 'node:net'
import type { PhoneSshIdentity, PhoneSshProof } from '#shared/rpc-contract/ssh/phone-ssh'

const ALGORITHM = 'ecdsa-sha2-nistp256'
const HOST = 'ssh-ed25519'
const BOUND = 'publickey-hostbound-v00@openssh.com'
const REJECTED = 'SSH authentication did not match this login.'

function requireMatch(ok: boolean): asserts ok {
  if (!ok) {
    throw new Error(REJECTED)
  }
}

function bytes(value: string): Buffer {
  const decoded = Buffer.from(value, 'base64')
  requireMatch(decoded.toString('base64') === value)
  return decoded
}

function uint(value: number): Buffer {
  const result = Buffer.alloc(4)
  result.writeUInt32BE(value)
  return result
}

function field(value: Buffer | string): Buffer {
  const data = Buffer.from(value)
  return Buffer.concat([uint(data.length), data])
}

function mpint(value: Buffer): Buffer {
  let index = 0
  while (index < value.length && value[index] === 0) {
    index++
  }
  const significant = value.subarray(index)
  return field(significant[0]! >= 128 ? Buffer.concat([Buffer.of(0), significant]) : significant)
}

class Packet {
  private cursor = 0
  constructor(private readonly packet: Buffer) {}

  take(size: number): Buffer {
    const data = this.packet.subarray(this.cursor, this.cursor + size)
    requireMatch(data.length === size)
    this.cursor += size
    return data
  }

  string(): Buffer {
    return this.take(this.take(4).readUInt32BE())
  }

  expect(data: Buffer): void {
    requireMatch(this.take(data.length).equals(data))
  }

  finish(): void {
    requireMatch(this.cursor === this.packet.length)
  }
}

function publicKey(blob: Buffer, prefix: Buffer, length: number, header: string) {
  const packet = new Packet(blob)
  packet.expect(prefix)
  const key = packet.string()
  packet.finish()
  requireMatch(key.length === length)
  return createPublicKey({
    format: 'der',
    type: 'spki',
    key: Buffer.concat([Buffer.from(header, 'hex'), key])
  })
}

// OpenSSH PROTOCOL.agent: only bind (27), list (11) and one sign (13), in that order.
export function phoneSshAgent(
  identity: PhoneSshIdentity,
  approve: (proof: PhoneSshProof) => Promise<string>
) {
  const hostKey = bytes(identity.hostKey)
  const userKey = bytes(identity.publicKey)
  const server = publicKey(hostKey, field(HOST), 32, '302a300506032b6570032100')
  const phone = publicKey(
    userKey,
    Buffer.concat([field(ALGORITHM), field('nistp256')]),
    65,
    '3059301306072a8648ce3d020106082a8648ce3d030107034200'
  )
  const account = identity.destination.split('@')[0]!
  let binding: { session: Buffer; signature: Buffer } | undefined
  let step = 0

  return async (frame: Buffer): Promise<Buffer> => {
    const packet = new Packet(frame)
    switch (step++) {
      case 0: {
        packet.expect(Buffer.of(27))
        packet.expect(field('session-bind@openssh.com'))
        packet.expect(field(hostKey))
        const session = packet.string()
        requireMatch([32, 48, 64].includes(session.length))
        const signed = new Packet(packet.string())
        signed.expect(field(HOST))
        const signature = signed.string()
        signed.finish()
        packet.expect(Buffer.of(0)) // A forwarding bind must never authorize this agent.
        packet.finish()
        requireMatch(signature.length === 64 && verify(null, session, server, signature))
        binding = { session, signature }
        return Buffer.of(6)
      }
      case 1:
        requireMatch(!!binding && frame.equals(Buffer.of(11)))
        return Buffer.concat([Buffer.of(12), uint(1), field(userKey), field('Orca Mobile')])
      case 2: {
        requireMatch(!!binding)
        const { session, signature } = binding
        binding = undefined
        packet.expect(Buffer.of(13))
        packet.expect(field(userKey))
        const payload = packet.string()
        packet.expect(uint(0))
        packet.finish()

        const auth = new Packet(payload)
        auth.expect(field(session))
        auth.expect(Buffer.of(50)) // SSH_MSG_USERAUTH_REQUEST
        auth.expect(field(account))
        auth.expect(field('ssh-connection'))
        const method = auth.string()
        const hostbound = method.equals(Buffer.from(BOUND))
        requireMatch(hostbound || method.equals(Buffer.from('publickey')))
        auth.expect(Buffer.of(1))
        auth.expect(field(ALGORITHM))
        auth.expect(field(userKey))
        if (hostbound) {
          auth.expect(field(hostKey))
        }
        auth.finish()
        const signed = bytes(
          await approve({
            session: session.toString('base64'),
            hostSignature: signature.toString('base64'),
            hostbound
          })
        )
        requireMatch(
          signed.length === 64 &&
            verify('sha256', payload, { key: phone, dsaEncoding: 'ieee-p1363' }, signed)
        )
        const pair = Buffer.concat([mpint(signed.subarray(0, 32)), mpint(signed.subarray(32))])
        return Buffer.concat([Buffer.of(14), field(Buffer.concat([field(ALGORITHM), field(pair)]))])
      }
      default:
        throw new Error(REJECTED)
    }
  }
}

export async function servePhoneAgent(
  socket: Socket,
  agent: ReturnType<typeof phoneSshAgent>
): Promise<void> {
  const buffer = Buffer.alloc(1024)
  let used = 0
  let replies = 0
  // The largest supported sign request is under 512 bytes, including a 63-byte account.
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    requireMatch(Buffer.isBuffer(chunk) && used + chunk.length <= buffer.length)
    used += chunk.copy(buffer, used)
    if (used < 4) {
      continue
    }
    const size = buffer.readUInt32BE(0)
    requireMatch(size > 0 && size <= buffer.length - 4 && used <= size + 4)
    if (used !== size + 4) {
      continue
    }
    // The session binding outlives this frame.
    const reply = await agent(Buffer.from(buffer.subarray(4, used)))
    requireMatch(!socket.destroyed)
    socket.write(field(reply))
    used = 0
    if (++replies === 3) {
      socket.end()
      return
    }
  }
  throw new Error(REJECTED)
}
