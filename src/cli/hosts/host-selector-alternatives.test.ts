import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveSshHostTargetId } from './host-selector-alternatives'

afterEach(() => {
  vi.restoreAllMocks()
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
