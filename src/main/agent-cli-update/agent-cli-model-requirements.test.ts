import { expect, it, vi } from 'vitest'

const fetch = vi.hoisted(() => vi.fn())
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch }) }))

import { readModelsNeedingCliUpdate } from './agent-cli-model-requirements'

it('uses the bundled model requirements instead of fetching the upstream list', async () => {
  await expect(readModelsNeedingCliUpdate('codex', '0.0.0', '99.0.0')).resolves.toBeInstanceOf(
    Array
  )
  expect(fetch).not.toHaveBeenCalled()
})
