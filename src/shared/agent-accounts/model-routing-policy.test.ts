import { expect, it } from 'vitest'
import { chooseRoutingModel, ModelRoutingPolicySchema } from './model-routing-policy'

it('keeps the quality floor and holds high-stakes work when its best approved model is unavailable', () => {
  const policy = ModelRoutingPolicySchema.parse({
    enabled: true,
    defaultTask: 'complex',
    candidates: [
      {
        id: 'best',
        provider: 'codex',
        model: 'best',
        quality: 4,
        relativeCost: 8,
        evidence: 'Difficult-task review passed',
        approved: true
      },
      {
        id: 'strong',
        provider: 'codex',
        model: 'strong',
        quality: 3,
        relativeCost: 3,
        evidence: 'Reasoning checks passed',
        approved: true
      },
      {
        id: 'routine',
        provider: 'codex',
        model: 'routine',
        quality: 2,
        relativeCost: 1,
        evidence: 'Routine checks passed',
        approved: true
      },
      {
        id: 'unreviewed',
        provider: 'codex',
        model: 'unreviewed',
        quality: 4,
        relativeCost: 0.1,
        evidence: 'Listing only',
        approved: false
      }
    ]
  })
  const available = new Set(['best', 'strong', 'routine', 'unreviewed'])
  expect(chooseRoutingModel(policy, 'codex', 'high-stakes', available)?.model).toBe('best')
  expect(chooseRoutingModel(policy, 'codex', 'routine', available)?.model).toBe('routine')
  available.delete('best')
  expect(chooseRoutingModel(policy, 'codex', 'high-stakes', available)).toBeNull()
  expect(chooseRoutingModel(policy, 'codex', 'complex', available)?.model).toBe('strong')
  expect(chooseRoutingModel(policy, 'claude', 'routine', available)).toBeNull()
  expect(
    ModelRoutingPolicySchema.safeParse({
      ...policy,
      candidates: [{ ...policy.candidates[0], evidence: '' }]
    }).success
  ).toBe(false)
})
