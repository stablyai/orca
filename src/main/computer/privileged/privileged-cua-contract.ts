import { createHash, createPublicKey, verify } from 'node:crypto'

export type PrivilegedCuaPane = 'accessibility' | 'screenshots'
export type PrivilegedCuaPlan = Readonly<{
  host: Uint8Array
  executor: Uint8Array
  nonce: Uint8Array
  pane: 1 | 2
  issuedAt: number
  expiresAt: number
}>

const join = (...parts: Uint8Array[]): Buffer => Buffer.concat(parts)
const uint = (value: number, major = 0): Buffer => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('invalid_plan')
  }
  if (value < 24) {
    return Buffer.from([(major << 5) | value])
  }
  const count = value <= 255 ? 1 : value <= 65535 ? 2 : value <= 0xffffffff ? 4 : 8
  const prefix = (major << 5) | (count === 1 ? 24 : count === 2 ? 25 : count === 4 ? 26 : 27)
  const output = Buffer.alloc(count + 1)
  output[0] = prefix
  let remaining = BigInt(value)
  for (let index = count; index > 0; index--) {
    output[index] = Number(remaining & 255n)
    remaining >>= 8n
  }
  return output
}
const bytes = (value: Uint8Array): Buffer => join(uint(value.length, 2), value)
const text = (value: string): Buffer => join(uint(Buffer.byteLength(value), 3), Buffer.from(value))
const protectedHeader = Buffer.from('a10126', 'hex')

export function privilegedCuaPayload(plan: PrivilegedCuaPlan): Buffer {
  if (
    plan.host.length !== 32 ||
    plan.executor.length !== 16 ||
    plan.nonce.length !== 32 ||
    ![1, 2].includes(plan.pane) ||
    !Number.isSafeInteger(plan.issuedAt) ||
    !Number.isSafeInteger(plan.expiresAt) ||
    plan.issuedAt < 0 ||
    plan.expiresAt <= plan.issuedAt ||
    plan.expiresAt - plan.issuedAt > 120
  ) {
    throw new Error('invalid_plan')
  }
  return join(
    Buffer.from([0x88]),
    text('orca.privileged-cua.run'),
    uint(1),
    bytes(plan.host),
    bytes(plan.executor),
    bytes(plan.nonce),
    uint(plan.pane),
    uint(plan.issuedAt),
    uint(plan.expiresAt)
  )
}

export function privilegedCuaDigest(plan: PrivilegedCuaPlan): Buffer {
  return createHash('sha256').update(privilegedCuaPayload(plan)).digest()
}

export function privilegedCuaSignatureInput(plan: PrivilegedCuaPlan): Buffer {
  return join(
    Buffer.from([0x84]),
    text('Signature1'),
    bytes(protectedHeader),
    bytes(Buffer.alloc(0)),
    bytes(privilegedCuaPayload(plan))
  )
}

export function verifyPrivilegedCuaProof(
  proof: Uint8Array,
  plan: PrivilegedCuaPlan,
  publicKeyX963: Uint8Array
): boolean {
  try {
    const prefix = join(
      Buffer.from([0xd2, 0x84]),
      bytes(protectedHeader),
      Buffer.from([0xa0]),
      bytes(privilegedCuaPayload(plan)),
      Buffer.from([0x58, 0x40])
    )
    const input = Buffer.from(proof)
    if (
      input.length !== prefix.length + 64 ||
      !input.subarray(0, prefix.length).equals(prefix) ||
      publicKeyX963.length !== 65 ||
      publicKeyX963[0] !== 4
    ) {
      return false
    }
    const point = Buffer.from(publicKeyX963)
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url')
      }
    })
    return verify(
      'sha256',
      privilegedCuaSignatureInput(plan),
      { key, dsaEncoding: 'ieee-p1363' },
      input.subarray(prefix.length)
    )
  } catch {
    return false
  }
}
