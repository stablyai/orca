import { join } from 'node:path'
import {
  knowledgeMaintenanceInputSchema,
  type KnowledgeMaintenanceInput,
  type KnowledgeMaintenanceResponse
} from '../../../shared/knowledge/knowledge-maintenance'
import type {
  KnowledgeMaintenancePass,
  KnowledgeMaintenanceResult
} from './knowledge-maintenance-state'
import type { KnowledgeRegistry } from './knowledge-registry'
import { withFileTransactionLock } from '../../../main/filesystem/file-transaction-lock'
import {
  nextKnowledgeMaintenanceSlot,
  prepareKnowledgeMaintenanceSchedule
} from './knowledge-maintenance-schedule'
import {
  knowledgeMaintenanceFailure,
  knowledgeMaintenanceTargets,
  openKnowledgeMaintenanceStore
} from './knowledge-maintenance-targets'

function sameScope(a: KnowledgeMaintenanceResult, b: KnowledgeMaintenanceResult): boolean {
  return a.vaultId === b.vaultId && JSON.stringify(a.scope) === JSON.stringify(b.scope)
}

function addResult(pass: KnowledgeMaintenancePass, value: KnowledgeMaintenanceResult): void {
  const previous = pass.results.findIndex((entry) => sameScope(entry, value))
  if (previous === -1) {
    pass.results.push(value)
    return
  }
  const prior = pass.results[previous]!
  pass.results[previous] = {
    ...value,
    visited: prior.visited + value.visited,
    linked: prior.linked + value.linked,
    resumed: prior.resumed + value.resumed,
    ambiguous: prior.ambiguous + value.ambiguous,
    noSubject: prior.noSubject + value.noSubject
  }
}

async function maintenanceStep(
  registry: KnowledgeRegistry,
  input: KnowledgeMaintenanceInput,
  assertCurrent: () => void
): Promise<KnowledgeMaintenanceResponse> {
  assertCurrent()
  registry.assertCurrent()
  const previous = registry.maintenance.read()
  let state
  try {
    state = prepareKnowledgeMaintenanceSchedule(input, previous)
  } catch (error) {
    return {
      state: 'invalid',
      nextSlot: null,
      wakeAt: input.now + 60_000,
      warning: (error instanceof Error ? error.message : String(error)).slice(0, 1000)
    }
  }
  const save = () => {
    assertCurrent()
    registry.assertCurrent()
    registry.maintenance.write(state)
  }
  if (state !== previous) {
    save()
  }
  const catchUp = state.running
    ? state.running.startedAt < input.bootedAt
    : state.nextSlot <= input.bootedAt
  const wakeAt = Math.max(
    state.running ? input.now : state.nextSlot,
    catchUp ? input.bootedAt + 60_000 : 0
  )
  if (input.now < wakeAt) {
    return { state: 'waiting', nextSlot: state.nextSlot, wakeAt }
  }
  if (!state.running) {
    const slot = state.nextSlot
    const planned = await knowledgeMaintenanceTargets(registry, input.botIds, assertCurrent)
    state.nextSlot = nextKnowledgeMaintenanceSlot(input, input.now)
    if (!planned.targets.length && !planned.results.length) {
      save()
      return { state: 'waiting', nextSlot: state.nextSlot, wakeAt: state.nextSlot }
    }
    state.running = {
      slot,
      startedAt: input.now,
      recovered: false,
      ...planned
    }
    save()
  } else if (catchUp) {
    state.running.recovered = true
    save()
  }
  const pass = state.running
  const target = pass.targets[0]
  if (target) {
    if (target.pending) {
      pass.recovered = true
    }
    const binding = registry.binding(target.botId)
    if (
      !binding ||
      !input.botIds.includes(target.botId) ||
      binding.state !== 'ready' ||
      !binding.writesEnabled ||
      binding.vaultId !== target.vaultId ||
      binding.revision !== target.revision
    ) {
      addResult(pass, {
        ...knowledgeMaintenanceFailure(
          target.vaultId,
          'Knowledge maintenance binding changed or writes are disabled'
        ),
        scope: target.scope,
        state: 'skipped'
      })
      pass.targets.shift()
    } else {
      target.pending = true
      save()
      try {
        const { store } = await openKnowledgeMaintenanceStore(registry, binding)
        try {
          const result = await store.relink(
            { dryRun: false, limit: 500, cursor: target.cursor },
            {
              agentId: target.botId,
              scope: target.scope,
              writesEnabled: true,
              assertCurrent: () => {
                assertCurrent()
                registry.assertCurrent()
                const current = registry.binding(target.botId)
                if (
                  !current ||
                  !current.writesEnabled ||
                  current.state !== 'ready' ||
                  current.vaultId !== binding.vaultId ||
                  current.revision !== binding.revision
                ) {
                  throw new Error('Knowledge maintenance binding changed or writes are disabled')
                }
              }
            }
          )
          addResult(pass, {
            vaultId: target.vaultId,
            scope: target.scope,
            state: 'completed',
            visited: result.visited,
            linked: result.linked,
            resumed: result.resumed,
            ambiguous: result.ambiguous,
            noSubject: result.noSubject
          })
          if (result.nextCursor) {
            target.cursor = result.nextCursor
            delete target.pending
          } else {
            pass.targets.shift()
          }
        } finally {
          store.close()
        }
      } catch (error) {
        assertCurrent()
        registry.assertCurrent()
        addResult(pass, {
          ...knowledgeMaintenanceFailure(target.vaultId, error),
          scope: target.scope
        })
        pass.targets.shift()
      }
    }
  }
  const complete = pass.targets.length === 0
  if (complete) {
    pass.finishedAt = input.now
    state.last = pass
    state.running = null
  }
  save()
  return {
    state: complete ? 'completed' : 'running',
    nextSlot: state.nextSlot,
    wakeAt: complete ? state.nextSlot : input.now
  }
}

export async function runKnowledgeMaintenance(
  registry: KnowledgeRegistry,
  value: KnowledgeMaintenanceInput,
  assertCurrent: () => void
): Promise<KnowledgeMaintenanceResponse> {
  const input = knowledgeMaintenanceInputSchema.parse(value)
  assertCurrent()
  registry.assertCurrent()
  try {
    return await withFileTransactionLock(
      join(registry.directory, 'maintenance'),
      () => maintenanceStep(registry, input, assertCurrent),
      { retries: 0 }
    )
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ELOCKED'
    ) {
      return { state: 'busy', nextSlot: null, wakeAt: input.now + 60_000 }
    }
    throw error
  }
}
