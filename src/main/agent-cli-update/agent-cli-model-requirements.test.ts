import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import * as requirements from './agent-cli-model-requirements'

afterEach(() => setMainHttpClient(null))

it('keeps a valid model beside malformed ones and leaves a bad version floor unknown', async () => {
  const opus = { agent: 'claude', id: 'claude-opus-6', name: 'Opus 6', minVersion: '0.0.0' }
  const good = { ...opus, runsFrom: null, family: 'opus' }
  const models = [{ ...good, id: 'claude opus; rm' }, null, good, { ...opus, runsFrom: 'soon' }]
  setMainHttpClient({
    fetch: async () => new Response(JSON.stringify({ models })),
    proxySession: () => null
  })
  await requirements.refreshModelRequirementsOnDemand()

  expect(requirements.knownModelRequirements().models).toEqual([good, opus])
})
