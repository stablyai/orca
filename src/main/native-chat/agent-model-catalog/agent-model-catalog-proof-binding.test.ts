import { expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../shared/agent-session/agent-session-wire'
import { harness, listing } from './agent-model-catalog-account-list-test-support'
import { AgentModelCatalogStore } from './agent-model-catalog-store'

const observationOf = (result: AgentSessionModelCatalogResult) =>
  'observation' in result ? result.observation : undefined

it('rows borrowed from the account listing carry no proof of the workspace scope', async () => {
  const { service, hold } = harness('codex')
  const base = await service.read({
    agent: 'codex',
    waitForListing: true,
    relist: true,
    requestId: 'req-base'
  })
  expect(observationOf(base)).toMatchObject({ requestId: 'req-base', refreshed: true })

  // The workspace's own listing is still running, so the answer borrows the account's rows.
  const release = hold('/project-b')
  const borrowed = await service.read({
    agent: 'codex',
    workspacePath: '/project-b',
    relist: true,
    requestId: 'req-ws'
  })
  release()
  expect(borrowed.origin).not.toBe('unknown')
  expect(observationOf(borrowed)).toBeUndefined()
})

it('the proof names the scope and sequence of the entry the rows came from', async () => {
  const { service, store } = harness('codex')
  const read = await service.read({
    agent: 'codex',
    waitForListing: true,
    relist: true,
    requestId: 'req-1'
  })
  const observation = observationOf(read)
  expect(observation).toBeDefined()
  const entry = store.observation(observation!.scope)
  expect(entry?.observationSeq).toBe(observation?.observationSeq)
  expect(entry?.fetchedAt).toBe(read.origin === 'unknown' ? undefined : read.fetchedAt)
})

it('a listing published while the read resumes cannot lend its proof to the rows already taken', async () => {
  let clock = 1000
  const store = new AgentModelCatalogStore({ now: () => clock })
  const { service } = harness('codex', { store })
  const first = await service.read({ agent: 'codex', waitForListing: true })
  const scope = observationOf(first)?.scope
  expect(scope).toBeDefined()
  const before = store.observation(scope!)
  expect(before?.observationSeq).toBeDefined()

  // The next probe lands in the microtask between taking the rows and answering.
  const observe = store.observation.bind(store)
  let armed = true
  vi.spyOn(store, 'observation').mockImplementation((fingerprint) => {
    if (armed && fingerprint === scope) {
      armed = false
      queueMicrotask(() => {
        clock = 2000
        store.recordSuccess(scope!, 'codex', listing(['gpt-z']), 'discovery')
      })
    }
    return observe(fingerprint)
  })
  const read = await service.read({ agent: 'codex', relist: true, requestId: 'req-race' })
  expect(store.observation(scope!)?.observationSeq).toBeGreaterThan(before!.observationSeq!)

  expect(read.origin === 'unknown' ? null : read.models.map((model) => model.id)).not.toContain(
    'gpt-z'
  )
  expect(observationOf(read)).toMatchObject({
    scope,
    observationSeq: before!.observationSeq,
    confirmedAt: before!.confirmedAt
  })
  expect(observationOf(read)?.refreshed).toBeUndefined()
})
