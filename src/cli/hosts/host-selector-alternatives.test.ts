import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatSavedEnvironmentSelector,
  resolveSshHostTargetId
} from './host-selector-alternatives'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('resolveSshHostTargetId', () => {
  it('reports an unreachable host instead of an unknown SSH target', async () => {
    const client = new RuntimeClient('/mock/orca', undefined, null, null)
    vi.spyOn(client, 'call').mockRejectedValue(
      new RuntimeClientError('runtime_unavailable', 'Could not reach the Orca runtime.')
    )

    await expect(resolveSshHostTargetId(client, 'box', async () => [])).rejects.toMatchObject({
      code: 'runtime_unavailable'
    })
  })
})

it.each([
  ["Bob's$lab", 'paired-id'],
  ['100% lab', 'paired-id'],
  ['t14s (Win11)', '"t14s (Win11)"'],
  ['lab', 'lab'],
  ['LOCAL', 'paired-id']
])('gives every Windows shell a copyable selector for the saved name %s', (name, selector) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  // cmd started from Git Bash inherits this, so it must not decide the quotes.
  vi.stubEnv('MSYSTEM', 'MINGW64')
  expect(formatSavedEnvironmentSelector({ name, id: 'paired-id' })).toBe(
    `--environment ${selector}`
  )
})
