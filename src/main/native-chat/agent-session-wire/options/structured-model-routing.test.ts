import { expect, it } from 'vitest'
import { routeStructuredModel } from './structured-model-routing'
import type { ModelRoutingPolicy } from '../../../../shared/agent-accounts/model-routing-policy'

it('routes automatic turns only from finished inventory, preserves pins, and rejects policy changes during discovery', async () => {
  let policy: ModelRoutingPolicy = {
    enabled: true,
    defaultTask: 'complex',
    candidates: [
      {
        id: 'approved',
        provider: 'codex',
        model: 'approved',
        quality: 4,
        relativeCost: 1,
        evidence: 'Reasoning review passed',
        approved: true
      }
    ]
  }
  const record = {
    provider: 'codex',
    sessionId: 'fixture-chat',
    options: { routingTask: 'high-stakes', model: 'old' }
  }
  const deps = {
    modelRoutingPolicy: () => policy,
    modelCatalog: {
      read: async () => ({
        origin: 'probe' as const,
        fetchedAt: 1_700_000_000_000,
        models: [{ id: 'approved', label: 'Approved', isDefault: true, efforts: [] }]
      })
    }
  }
  expect(
    await routeStructuredModel(deps, record, {
      model: 'old',
      effort: 'ultra',
      serviceTier: 'ultrafast'
    })
  ).toEqual({ model: 'approved' })
  expect(
    await routeStructuredModel(
      deps,
      { ...record, options: { ...record.options, routingTask: 'pinned' } },
      { model: 'old' }
    )
  ).toEqual({ model: 'old' })
  expect(await routeStructuredModel(deps, record, { model: 'manual' })).toEqual({ model: 'manual' })
  policy = {
    ...policy,
    candidates: [
      ...policy.candidates,
      {
        id: 'economy',
        provider: 'codex',
        model: 'old',
        quality: 2,
        relativeCost: 0.5,
        evidence: 'Routine checks passed',
        approved: true
      }
    ]
  }
  const routine = { ...record, options: { ...record.options, routingTask: 'routine' } }
  expect(await routeStructuredModel(deps, routine, { model: 'old' }, true)).toEqual({
    model: 'approved'
  })

  await expect(
    routeStructuredModel(
      {
        ...deps,
        modelCatalog: {
          read: async () => ({ ...(await deps.modelCatalog.read()), listingInProgress: true })
        }
      },
      record,
      { model: 'old' }
    )
  ).rejects.toThrow()
  await expect(
    routeStructuredModel(
      {
        ...deps,
        modelCatalog: {
          read: async () => {
            policy = { ...policy, enabled: false }
            return deps.modelCatalog.read()
          }
        }
      },
      record,
      { model: 'old' }
    )
  ).rejects.toThrow()
})
