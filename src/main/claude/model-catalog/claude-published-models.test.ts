import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { refreshModelRequirementsOnDemand } from '../../agent-cli-update/agent-cli-model-requirements'
import type { AgentModelCatalogEntry } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { publishedClaudeModels, type ClaudeListingProof } from './claude-published-models'

afterEach(() => setMainHttpClient(null))

const proof: ClaudeListingProof = { cliVersion: '2.1.300', ownProgram: true, disabled: [] }

it('adds a valid model beside malformed ones', async () => {
  const good = {
    agent: 'claude',
    id: 'claude-opus-9',
    name: 'Opus 9',
    runsFrom: null,
    family: 'opus'
  }
  const models = [{ ...good, id: 'claude opus; rm' }, null, { ...good, family: 'sonnet' }, good]
  setMainHttpClient({
    fetch: async () => new Response(JSON.stringify({ models })),
    proxySession: () => null
  })
  await refreshModelRequirementsOnDemand()

  const listed = [{ id: 'claude-opus-5-4', label: 'Opus 5.4', isDefault: true, efforts: [] }]
  const rows = publishedClaudeModels(listed, proof).models.map(({ id }) => id)
  expect(rows).toEqual(['claude-opus-9', 'claude-opus-5-4'])
})

it('trusts a personal login only from its own latest answer, never a saved one', async () => {
  let saved: readonly AgentModelCatalogEntry[] = []
  const open = async () => {
    const store = new AgentModelCatalogStore({ now: () => 2000 })
    await store.attachPersistence({
      load: async () => [...saved],
      save: (entries) => void (saved = entries()),
      flush: async () => {}
    })
    store.observeInputs('list', 'setup')
    const answer = (complete: boolean, now?: ClaudeListingProof) => {
      const models = [{ id: 'opus', label: 'Opus', isDefault: true, efforts: [] }]
      const success = { models, origin: 'probe', complete, proof: now } as const
      store.recordSuccess('list', 'claude', success, 'discovery')
      return store.proof('list')
    }
    return { store, answer }
  }
  const first = await open()
  expect(first.answer(true, proof)).toEqual(proof)
  first.store.relistScope('list')
  expect(first.store.proof('list')).toEqual(proof)
  const restricted = { ...proof, disabled: ['claude-opus-5-6'] }
  expect(first.answer(true, restricted)).toEqual(restricted)
  expect(first.answer(false)).toBeUndefined()
  first.answer(true, proof)
  first.store.observeInputs('list', 'another account')
  expect(first.store.proof('list')).toBeUndefined()

  const second = await open()
  expect(second.store.proof('list')).toBeUndefined()
  expect(second.answer(false, proof)).toEqual(proof)
  second.store.expireAgent('claude')
  expect(second.store.proof('list')).toBeUndefined()
})
