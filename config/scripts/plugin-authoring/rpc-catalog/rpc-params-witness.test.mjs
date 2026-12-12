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
