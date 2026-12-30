import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  privilegedCuaDigest,
  privilegedCuaPayload,
  privilegedCuaSignatureInput,
  verifyPrivilegedCuaProof,
  type PrivilegedCuaPlan
} from './privileged-cua-contract'
import {
  verifyPrivilegedCuaPolicy,
  type PrivilegedCuaGreenPass,
  type PrivilegedCuaPolicyDecision,
  type PrivilegedCuaPolicyVerifier
} from './privileged-cua-policy'

const vector = z
  .record(z.string(), z.union([z.string(), z.number()]))
  .parse(
    JSON.parse(
      readFileSync(
        new URL(
          '../../../../native/computer-use-macos/Tests/OrcaComputerUseMacOSTests/PrivilegedCUAVectors.json',
          import.meta.url
        ),
        'utf8'
      )
    )
  )
const hex = (key: string): Buffer => Buffer.from(String(vector[key]), 'hex')
const plan: PrivilegedCuaPlan = {
  host: hex('host'),
  executor: hex('executor'),
  nonce: hex('nonce'),
  pane: 1,
  issuedAt: Number(vector.issuedAt),
  expiresAt: Number(vector.expiresAt)
}
const proof = hex('proof'),
  publicKey = hex('publicKey')
const decision = (
  change: Partial<PrivilegedCuaPolicyDecision> = {}
): PrivilegedCuaPolicyDecision => ({
  planDigest: privilegedCuaDigest(plan),
  nonce: plan.nonce,
  expiresAt: plan.expiresAt,
  allowedPanes: [1],
  remainingSteps: 1,
  revoked: false,
  auditCommitted: true,
  ...change
})
const verifier = (
  change: Partial<PrivilegedCuaPolicyDecision> = {}
): PrivilegedCuaPolicyVerifier => ({
  authorize: async ({ leaseID }) => decision({ leaseID, ...change })
})
const lease = (
  hours: 1 | 4 | 24,
  change: Partial<PrivilegedCuaGreenPass> = {}
): PrivilegedCuaGreenPass => ({
  id: 'approved-lease',
  host: plan.host,
  panes: [1],
  durationHours: hours,
  issuedAt: plan.issuedAt,
  expiresAt: plan.issuedAt + hours * 3600,
  remainingSteps: 1,
  ...change
})

describe('privileged CUA closed COSE / CBOR profile', () => {
  it('matches the independently encoded Swift-shared hardcoded vector', () => {
    expect(privilegedCuaPayload(plan)).toEqual(hex('payload'))
    expect(privilegedCuaSignatureInput(plan)).toEqual(hex('signatureInput'))
    expect(privilegedCuaDigest(plan).toString('hex')).toBe(
      '8104951cb250c2a2b6fa1cbe07b15f62137732ce729a6d6e322c5ab3d0c08c5c'
    )
    expect(verifyPrivilegedCuaProof(proof, plan, publicKey)).toBe(true)
  })
  it.each(['tamper', 'algorithm', 'duplicate-map', 'noncanonical', 'der', 'trailing', 'truncated'])(
    'rejects %s proof encodings',
    (mutation) => {
      let input = Buffer.from(proof)
      if (mutation === 'tamper') {
        input[input.length - 1] ^= 1
      }
      if (mutation === 'algorithm') {
        input[5] = 0x27
      }
      if (mutation === 'duplicate-map') {
        input = Buffer.concat([
          input.subarray(0, 2),
          Buffer.from('46a201260126', 'hex'),
          input.subarray(6)
        ])
      }
      if (mutation === 'noncanonical') {
        input = Buffer.concat([
          input.subarray(0, 2),
          Buffer.from('44a1013806', 'hex'),
          input.subarray(6)
        ])
      }
      if (mutation === 'der') {
        input = Buffer.concat([
          input.subarray(0, -66),
          Buffer.from('584630440220', 'hex'),
          input.subarray(-64)
        ])
      }
      if (mutation === 'trailing') {
        input = Buffer.concat([input, Buffer.from([0])])
      }
      if (mutation === 'truncated') {
        input = input.subarray(0, -1)
      }
      expect(verifyPrivilegedCuaProof(input, plan, publicKey)).toBe(false)
    }
  )
  it.each(['host', 'executor', 'nonce', 'pane', 'issuedAt', 'expiresAt'] as const)(
    'binds %s to the exact plan',
    (field) => {
      const changed: PrivilegedCuaPlan = {
        ...plan,
        [field]:
          field === 'pane'
            ? 2
            : field === 'issuedAt'
              ? plan.issuedAt + 1
              : field === 'expiresAt'
                ? plan.expiresAt - 1
                : Buffer.alloc(field === 'executor' ? 16 : 32, 9)
      }
      expect(verifyPrivilegedCuaProof(proof, changed, publicKey)).toBe(false)
    }
  )
  it.each([0, 3, Number.NaN, -1, Infinity])('rejects unknown operation %s', (pane) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Deliberately invalid runtime input must reach the validator despite its closed static pane type.
    const invalid = { ...plan, pane } as PrivilegedCuaPlan
    expect(() => privilegedCuaPayload(invalid)).toThrow('invalid_plan')
  })
})

describe('optional online policy / Green Pass boundary', () => {
  it('cannot authorize past a lease deadline even when the run expires later', async () => {
    const authorization = {
      mode: 'green-pass' as const,
      lease: lease(1, {
        issuedAt: plan.issuedAt - 3599,
        expiresAt: plan.issuedAt + 1
      })
    }
    await expect(
      verifyPrivilegedCuaPolicy(plan, authorization, verifier(), plan.issuedAt)
    ).rejects.toThrow('policy_denied')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const reply = Promise.withResolvers<PrivilegedCuaPolicyDecision>()
      const pending = verifyPrivilegedCuaPolicy(
        plan,
        authorization,
        { authorize: () => reply.promise },
        plan.issuedAt
      )
      const denied = expect(pending).rejects.toThrow('policy_denied')
      await vi.advanceTimersByTimeAsync(1000)
      reply.resolve(decision({ leaseID: 'approved-lease', expiresAt: plan.issuedAt + 1 }))
      await denied
    } finally {
      vi.useRealTimers()
    }
  })
  it('times out an online verifier that never returns', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      const denied = expect(
        verifyPrivilegedCuaPolicy(
          plan,
          { mode: 'biometric' },
          { authorize: () => new Promise(() => {}) },
          plan.issuedAt
        )
      ).rejects.toThrow('policy_denied')
      await vi.advanceTimersByTimeAsync(2000)
      await denied
    } finally {
      vi.useRealTimers()
    }
  })
  it('cancels a pending policy decision with the kill switch', async () => {
    const controller = new AbortController()
    const pending = verifyPrivilegedCuaPolicy(
      plan,
      { mode: 'biometric' },
      { authorize: () => new Promise(() => {}) },
      plan.issuedAt,
      controller.signal
    )
    controller.abort()
    await expect(pending).rejects.toThrow('policy_denied')
  })
  it('keeps upstream Phase 1 self-contained', async () => {
    await expect(
      verifyPrivilegedCuaPolicy(plan, { mode: 'biometric' }, undefined, plan.issuedAt)
    ).resolves.toBeUndefined()
  })
  it('denies an unreachable configured verifier', async () => {
    await expect(
      verifyPrivilegedCuaPolicy(
        plan,
        { mode: 'biometric' },
        {
          authorize: async () => {
            throw new Error('offline')
          }
        },
        plan.issuedAt
      )
    ).rejects.toThrow('policy_denied')
  })
  it.each([
    { revoked: true },
    { auditCommitted: false },
    { remainingSteps: 0 },
    { allowedPanes: [1, 2] },
    { planDigest: Buffer.alloc(32) },
    { nonce: Buffer.alloc(32) },
    { expiresAt: plan.expiresAt + 1 },
    { leaseID: 'wrong-lease' }
  ] satisfies Partial<PrivilegedCuaPolicyDecision>[])(
    'denies widened or stale policy %j',
    async (change) => {
      await expect(
        verifyPrivilegedCuaPolicy(plan, { mode: 'biometric' }, verifier(change), plan.issuedAt)
      ).rejects.toThrow('policy_denied')
    }
  )
  it.each([1, 4, 24] as const)('requires online policy for an exact %ih lease', async (hours) => {
    const authorization = { mode: 'green-pass' as const, lease: lease(hours) }
    await expect(
      verifyPrivilegedCuaPolicy(plan, authorization, verifier(), plan.issuedAt)
    ).resolves.toBeUndefined()
    await expect(
      verifyPrivilegedCuaPolicy(plan, authorization, undefined, plan.issuedAt)
    ).rejects.toThrow('policy_denied')
    await expect(
      verifyPrivilegedCuaPolicy(plan, authorization, verifier({ revoked: true }), plan.issuedAt)
    ).rejects.toThrow('policy_denied')
    await expect(
      verifyPrivilegedCuaPolicy(plan, authorization, verifier(), authorization.lease.expiresAt)
    ).rejects.toThrow('policy_denied')
  })
  it.each([
    { remainingSteps: 0 },
    { host: Buffer.alloc(32) },
    { panes: [1, 2] },
    { expiresAt: plan.issuedAt + 3601 }
  ] satisfies Partial<PrivilegedCuaGreenPass>[])('rejects lease widening %j', async (change) => {
    await expect(
      verifyPrivilegedCuaPolicy(
        plan,
        { mode: 'green-pass', lease: lease(1, change) },
        verifier(),
        plan.issuedAt
      )
    ).rejects.toThrow('policy_denied')
  })
})
