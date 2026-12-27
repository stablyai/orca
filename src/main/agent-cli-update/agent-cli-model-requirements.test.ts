import { afterEach, expect, it } from 'vitest'
import { setMainHttpClient } from '../network/http-client'
import {
  knownModelRequirements,
  refreshModelRequirementsOnDemand
} from './agent-cli-model-requirements'

afterEach(() => setMainHttpClient(null))

it('keeps a valid model beside malformed ones and leaves a bad version floor unknown', async () => {
  const opus = { agent: 'claude', id: 'claude-opus-6', name: 'Opus 6', minVersion: '0.0.0' }
  const models = [
    { ...opus, id: 'claude opus; rm', runsFrom: null },
    { ...opus, id: 'claude-spoof-1', name: 'Opus \u202e6' },
    null,
    { ...opus, runsFrom: null, family: 'opus', section: 'main', efforts: ['low', 'warp', 7] },
    { ...opus, id: 'claude-opus-7', runsFrom: 'soon' }
  ]
  setMainHttpClient({
    fetch: async () => new Response(JSON.stringify({ models })),
    proxySession: () => null
  })
  await refreshModelRequirementsOnDemand()

  expect(knownModelRequirements().models).toEqual([
    { ...opus, runsFrom: null, family: 'opus', section: 'main', efforts: ['low'] },
    { ...opus, id: 'claude-opus-7', runsFrom: undefined }
  ])
})
