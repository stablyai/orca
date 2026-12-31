import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { parseKnownHosts } from './ssh-known-hosts'
import {
  createHostKeyVerifier,
  orderServerHostKeyAlgorithms,
  type HostKeyVerifierDeps
} from './ssh-host-key-verifier'

const ED_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
const ED_B = 'AAAAC3NzaC1lZDI1NTE5AAAAILu7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7'

function makeHostKeyBase64(keyType: string, payloadSeed: string): string {
  const typeBytes = Buffer.from(keyType, 'ascii')
  const typeLen = Buffer.alloc(4)
  typeLen.writeUInt32BE(typeBytes.length, 0)
  const payload = Buffer.from(payloadSeed.padEnd(32, '.'), 'ascii')
  const payloadLen = Buffer.alloc(4)
  payloadLen.writeUInt32BE(payload.length, 0)
  return Buffer.concat([typeLen, typeBytes, payloadLen, payload]).toString('base64')
}

function hashKnownHost(host: string): string {
  const salt = randomBytes(20)
  const hash = createHmac('sha1', salt).update(host).digest()
  return `|1|${salt.toString('base64')}|${hash.toString('base64')}`
}

const ECDSA_A = makeHostKeyBase64('ecdsa-sha2-nistp256', 'ecdsa-key-a')
const RSA_A = makeHostKeyBase64('ssh-rsa', 'rsa-key-a')
const SUPPORTED = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256',
  'ssh-rsa'
]

const blob = (base64: string): Buffer => Buffer.from(base64, 'base64')

function deps(overrides: Partial<HostKeyVerifierDeps> = {}): HostKeyVerifierDeps {
  return {
    host: 'example.com',
    port: 22,
    displayHost: 'example.com',
    strictHostKeyChecking: 'ask',
    policy: { kind: 'standard' },
    siteConfigSuppressed: false,
    knownHostsUnreadable: false,
    entries: [],
    isTrusted: () => 'unknown',
    rememberHostKey: vi.fn(),
    ...overrides
  }
}

function run(
  overrides: Partial<HostKeyVerifierDeps>,
  key = ED_A
): { accepted: boolean | undefined; returned: unknown } {
  let accepted: boolean | undefined
  const verifier = createHostKeyVerifier(deps(overrides))
  const returned = verifier(blob(key), (ok) => {
    accepted = ok
  })
  return { accepted, returned }
}

describe('the ssh2 host key verifier', () => {
  it('accepts a key the user already has in known_hosts', () => {
    const entries = parseKnownHosts(`example.com ssh-ed25519 ${ED_A}`)
    expect(run({ entries }).accepted).toBe(true)
  })

  it('rejects a changed key', () => {
    const entries = parseKnownHosts(`example.com ssh-ed25519 ${ED_B}`)
    expect(run({ entries }).accepted).toBe(false)
  })

  it('rejects a revoked key', () => {
    const entries = parseKnownHosts(`@revoked example.com ssh-ed25519 ${ED_A}`)
    expect(run({ entries }).accepted).toBe(false)
  })

  it('rejects a key whose own header cannot be read', () => {
    let accepted: boolean | undefined
    createHostKeyVerifier(deps())(Buffer.alloc(2), (ok) => {
      accepted = ok
    })
    expect(accepted).toBe(false)
  })

  // ssh2 may not catch a throw from inside the verifier, which would hang the handshake instead of
  // failing it.
  it('denies rather than throwing when a dependency fails', () => {
    const { accepted, returned } = run({
      isTrusted: () => {
        throw new Error('store unreadable')
      }
    })
    expect(accepted).toBe(false)
    expect(returned).toBeUndefined()
  })

  // A superseded attempt has nobody waiting on it; accepting would record trust for a connection
  // that no longer exists.
  it('denies once its connect attempt has been superseded', () => {
    const { accepted } = run({ isCurrentAttempt: () => false })
    expect(accepted).toBe(false)
  })

  describe('denials that bypass the policy', () => {
    // Reporting failure inside verifier catch must still deny, never escape and hang handshake.
    it('still denies when reporting the denial throws', () => {
      let accepted: boolean | undefined
      const verifier = createHostKeyVerifier(
        deps({
          onDecision: () => {
            throw new Error('listener blew up')
          }
        })
      )
      expect(() =>
        verifier(Buffer.alloc(2), (ok) => {
          accepted = ok
        })
      ).not.toThrow()
      expect(accepted).toBe(false)
    })
  })
})

describe('orderServerHostKeyAlgorithms', () => {
  it('ignores bare port-22 known_hosts entries when ordering algorithms for a non-default port', () => {
    const literalEntries = parseKnownHosts(
      [`example.com ssh-ed25519 ${ED_A}`, `[example.com]:2222 ecdsa-sha2-nistp256 ${ECDSA_A}`].join(
        '\n'
      )
    )
    expect(orderServerHostKeyAlgorithms(literalEntries, 'example.com', 2222, SUPPORTED)?.[0]).toBe(
      'ecdsa-sha2-nistp256'
    )

    const hashedEntries = parseKnownHosts(
      [
        `${hashKnownHost('example.com')} ssh-ed25519 ${ED_A}`,
        `${hashKnownHost('[example.com]:2222')} ecdsa-sha2-nistp256 ${ECDSA_A}`
      ].join('\n')
    )
    expect(orderServerHostKeyAlgorithms(hashedEntries, 'example.com', 2222, SUPPORTED)?.[0]).toBe(
      'ecdsa-sha2-nistp256'
    )

    const bareOnlyEntries = parseKnownHosts(`example.com ssh-ed25519 ${ED_A}`)
    expect(
      orderServerHostKeyAlgorithms(bareOnlyEntries, 'example.com', 2222, SUPPORTED, [
        'ecdsa-sha2-nistp256'
      ])?.[0]
    ).toBe('ecdsa-sha2-nistp256')
  })

  it('asks a non-default port for the bare host key type when that is the only evidence, revoked or not', () => {
    const bareLine = `example.com ssh-rsa ${RSA_A}`
    for (const contents of [bareLine, `@revoked ${bareLine}\n${bareLine}`]) {
      expect(
        orderServerHostKeyAlgorithms(parseKnownHosts(contents), 'example.com', 2222, SUPPORTED)?.[0]
      ).toBe('rsa-sha2-512')
    }
  })

  it('does not promote a key type whose matching known_hosts entry is revoked', () => {
    const entries = parseKnownHosts(
      [
        `@revoked [example.com]:2222 ssh-ed25519 ${ED_A}`,
        `[example.com]:2222 ssh-ed25519 ${ED_A}`,
        `[example.com]:2222 ecdsa-sha2-nistp256 ${ECDSA_A}`
      ].join('\n')
    )
    expect(orderServerHostKeyAlgorithms(entries, 'example.com', 2222, SUPPORTED)?.[0]).toBe(
      'ecdsa-sha2-nistp256'
    )
  })
})
