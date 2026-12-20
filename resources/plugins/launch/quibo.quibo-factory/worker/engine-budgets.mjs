import { organisation, safeMessage } from './engine-workflows.mjs'
import { SAMPLE_REFUSAL, SAMPLE_BUDGETS } from './sample-factory.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { organisation: null, budgets: [], targets: [], doctor: null, error: null }

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 */
export function registerBudgets(orca, engine) {
  orca.panels.handle('budgets', () =>
    engine.consistent(async () => {
      try {
        if (await sampleMode(orca)) {
          return SAMPLE_BUDGETS
        }
        const client = await engine.client()
        if (!client) {
          return EMPTY
        }
        const [budgets, projects, machines, doctor] = await Promise.all([
          client.budget.list(),
          client.members.projects(),
          client.machines.list(),
          client.doctor.limits()
        ])
        const scopes = [
          { kind: 'global', id: null, name: 'Whole organisation' },
          ...projects.map(({ id, name }) => ({ kind: 'project', id, name: `Project ${name}` })),
          ...machines.map(({ id, name }) => ({ kind: 'machine', id, name: `Machine ${name}` }))
        ]
        const same = (a, b) => a.kind === b.kind && a.id === b.id
        return {
          organisation: await organisation(orca),
          budgets: budgets.map((budget) => ({
            ...budget,
            name:
              scopes.find((scope) => same(scope, budget.scope))?.name ??
              `${budget.scope.kind} ${budget.scope.id}`
          })),
          targets: scopes.filter((scope) => !budgets.some((budget) => same(scope, budget.scope))),
          doctor,
          error: null
        }
      } catch (error) {
        return { ...EMPTY, error: safeMessage(error) }
      }
    })
  )

  // The engine decides who may change these; its refusal is shown as is.
  orca.panels.handle('budgetSave', async (input) => {
    try {
      if (await sampleMode(orca)) {
        return { error: SAMPLE_REFUSAL }
      }
      const client = await engine.client()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: 'The organisation changed. Refresh and try again.' }
      }
      if (input.action === 'budget') {
        const { scope, tiers, limit } = input
        await client.budget.set({ scope, tiers, limit })
      } else if (input.action === 'doctor') {
        const { maxConcurrent, maxPerWindow, windowMinutes } = input
        await client.doctor.setLimits({ maxConcurrent, maxPerWindow, windowMinutes })
      } else {
        return { error: 'Unknown action' }
      }
      return { error: null }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  })
}
