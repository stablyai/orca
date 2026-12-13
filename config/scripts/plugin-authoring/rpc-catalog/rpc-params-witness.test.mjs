import * as z from 'zod'
import { describe, expect, it } from 'vitest'
import { rpcParamsContract } from './rpc-params-wire-schemas.mjs'
import { judgeParamsCompatibility } from './rpc-params-witness.mjs'

const contract = (params) =>
  rpcParamsContract(
    Object.entries(params).map(([name, schema]) => ({ name, params: schema })),
    z
  )
const summary = ({ confirmed, unverified, runtimeOnly }) => ({
  confirmed: confirmed.map(({ method, reason, payload, shipped }) => ({
    method,
    reason,
    payload,
    shipped
  })),
  unverified: unverified.map(({ method, why }) => ({ method, why })),
  runtimeOnly: runtimeOnly.map(({ method, payload, issue }) => ({ method, payload, issue }))
})

describe('judgeParamsCompatibility', () => {
  it('confirms a break only with a payload base accepts and head rejects', () => {
    const base = contract({
      'settings.update': z
        .object({ a: z.boolean().optional(), retired: z.boolean().optional() })
        .strict()
    })
    const head = contract({ 'settings.update': z.object({ a: z.boolean().optional() }).strict() })
    expect(summary(judgeParamsCompatibility(base, head))).toEqual({
      confirmed: [
        {
          method: 'settings.update',
          reason: 'removed from a strict object, so senders are rejected',
          payload: { retired: false },
          shipped: true
        }
      ],
      unverified: [],
      runtimeOnly: []
    })
  })

  it('refutes a schema-level alarm the host tolerates at runtime', () => {
    const base = contract({ 'ui.set': z.object({ legacy: z.boolean().optional() }).strict() })
    const tolerant = z.preprocess(
      (value) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'legacy')),
      z.object({}).strict()
    )
    expect(summary(judgeParamsCompatibility(base, contract({ 'ui.set': tolerant })))).toEqual({
      confirmed: [],
      unverified: [{ method: 'ui.set', why: 'head still accepts the counterexample' }],
      runtimeOnly: []
    })
  })

  it('finds narrowing that only a refinement expresses', () => {
    const base = contract({ 'linear.update': z.object({ labels: z.array(z.string()).optional() }) })
    const head = contract({
      'linear.update': z.object({
        labels: z
          .array(z.string())
          .optional()
          .refine((labels) => (labels?.length ?? 0) <= 3, 'at most 3')
      })
    })
    const { runtimeOnly } = summary(judgeParamsCompatibility(base, head))
    expect(runtimeOnly.map(({ method, issue }) => ({ method, issue }))).toEqual([
      { method: 'linear.update', issue: 'labels: at most 3' }
    ])
  })

  it('holds only shapes some shipped release accepts', () => {
    const released = contract({ m: z.object({ x: z.string().optional() }).strict() })
    const base = contract({
      m: z.object({ x: z.string().optional(), unshipped: z.string().optional() }).strict()
    })
    const head = contract({ m: z.object({}).strict() })
    expect(
      summary(judgeParamsCompatibility(base, head, [released])).confirmed.map(
        ({ reason, shipped }) => ({
          reason,
          shipped
        })
      )
    ).toEqual([
      { reason: 'removed from a strict object, so senders are rejected', shipped: true },
      { reason: 'removed from a strict object, so senders are rejected', shipped: false }
    ])
  })
})

describe('judgeParamsCompatibility counterexample search', () => {
  const firstPayload = (base, head, releases) => {
    const { confirmed, runtimeOnly } = judgeParamsCompatibility(
      contract(base),
      contract(head),
      releases?.map(contract)
    )
    return [...confirmed, ...runtimeOnly].map(({ payload, shipped }) => ({ payload, shipped }))
  }

  it('picks numbers inside base interval and strings that match base pattern', () => {
    expect(
      firstPayload(
        { m: z.object({ n: z.number().min(0.1).lt(0.2) }) },
        { m: z.object({ n: z.number().min(0.1).max(0.15) }) }
      )
    ).toEqual([{ payload: { n: 0.175 }, shipped: true }])
    const oid = (pattern) => ({ m: z.object({ oid: z.string().regex(pattern) }) })
    expect(firstPayload(oid(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/), oid(/^[0-9a-f]{40}$/))).toEqual([
      { payload: { oid: 'a'.repeat(64) }, shipped: true }
    ])
  })

  it('probes inside object variants and with values of an undeclared type', () => {
    const target = (name) =>
      z.object({
        target: z.union([
          z.object({ kind: z.literal('named'), name }),
          z.object({ kind: z.literal('default') })
        ])
      })
    expect(
      firstPayload({ m: target(z.string()) }, { m: target(z.string().refine((v) => v !== '')) })
    ).toEqual([{ payload: { target: { kind: 'named', name: '' } }, shipped: true }])
    const lenient = z.preprocess(
      (v) => (typeof v === 'string' ? v : undefined),
      z.string().optional()
    )
    expect(
      firstPayload(
        { m: z.object({ page: lenient.meta({ type: 'string' }) }) },
        { m: z.object({ page: z.string().optional() }) }
      )
    ).toEqual([{ payload: { page: 1 }, shipped: true }])
  })

  it('keeps looking for a shipped counterexample past every unshipped one', () => {
    const released = { m: z.object({ legacy: z.enum(['legacy', 'current']) }).strict() }
    const base = { m: z.object({ legacy: z.enum(['obsolete', 'legacy', 'current']) }).strict() }
    const head = { m: z.object({ legacy: z.enum(['current']) }).strict() }
    expect(firstPayload(base, head, [released])).toEqual([
      { payload: { legacy: 'legacy' }, shipped: true }
    ])
  })

  it('builds valid siblings for recursive, intersected and release-only shapes', () => {
    const retiring = (fields) => ({
      base: { m: z.object({ ...fields, retired: z.boolean().optional() }).strict() },
      head: { m: z.object(fields).strict() }
    })
    const Node = z.object({
      get next() {
        return Node.nullable()
      }
    })
    const tree = retiring({ tree: Node })
    expect(firstPayload(tree.base, tree.head)).toEqual([
      { payload: { tree: { next: null }, retired: false }, shipped: true }
    ])
    const token = retiring({ token: z.intersection(z.string().min(1), z.string().max(10)) })
    expect(firstPayload(token.base, token.head)).toEqual([
      { payload: { token: 'a', retired: false }, shipped: true }
    ])
    const version = retiring({ version: z.enum(['v2', 'v1']) })
    const released = {
      m: z.object({ version: z.enum(['v1']), retired: z.boolean().optional() }).strict()
    }
    expect(firstPayload(version.base, version.head, [released])).toEqual([
      { payload: { version: 'v1', retired: false }, shipped: true }
    ])
  })

  it('probes head bounds and every undeclared scalar type', () => {
    expect(
      firstPayload(
        { m: z.object({ v: z.number() }) },
        { m: z.object({ v: z.xor([z.number(), z.number().min(2).max(3)]) }) }
      )
    ).toEqual([{ payload: { v: 2 }, shipped: true }])
    const lenient = z.preprocess(
      (v) => (typeof v === 'string' ? v : undefined),
      z.string().optional()
    )
    expect(
      firstPayload(
        { m: z.object({ page: lenient.meta({ type: 'string' }) }) },
        {
          m: z.object({
            page: z
              .unknown()
              .refine((v) => typeof v !== 'boolean', 'no booleans')
              .optional()
              .meta({ type: 'string' })
          })
        }
      )
    ).toEqual([{ payload: { page: true }, shipped: true }])
  })
})
