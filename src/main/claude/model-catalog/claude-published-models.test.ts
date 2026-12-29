import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../../network/http-client'
import { refreshModelRequirementsOnDemand } from '../../agent-cli-update/agent-cli-model-requirements'
import bundled from '../../agent-cli-update/agent-cli-model-requirements.json'
import { withPublishedClaudeModels } from './claude-published-models'

afterEach(() => setMainHttpClient(null))

const listed = [
  { id: 'claude-opus-5-4', label: 'Opus 5.4', isDefault: true, efforts: [] },
  { id: 'claude-sonnet-5-4', label: 'Sonnet 5.4', isDefault: false, efforts: [] }
]
const rows = (version: string | null) =>
  withPublishedClaudeModels(listed, version).map(({ id }) => id)

it('offers no model the running Claude is too old for', () => {
  expect(rows('2.1.289')).not.toContain('claude-fable-5-2')
  expect(rows(null)).not.toContain('claude-fable-5-2')
  expect(rows('2.1.290')).toContain('claude-fable-5-2')
})

it('adds a valid model beside malformed ones', async () => {
  const good = {
    agent: 'claude',
    id: 'claude-opus-9',
    name: 'Opus 9',
    runsFrom: null,
    family: 'opus'
  }
  const models = [
    { ...good, id: 'claude opus; rm' },
    null,
    { ...good, family: 'sonnet' },
    { ...good, id: 'claude-opus-10' },
    good
  ]
  setMainHttpClient({
    fetch: async () => new Response(JSON.stringify({ ...bundled, models })),
    proxySession: () => null
  })
  await refreshModelRequirementsOnDemand()
  expect(rows('2.1.300')).toEqual(['claude-opus-9', 'claude-opus-5-4', 'claude-sonnet-5-4'])
})
