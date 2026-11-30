import { afterEach, expect, it, vi } from 'vitest'
import { installApi } from '../../testing/web-preload-api-test-harness'

afterEach(() => vi.unstubAllGlobals())

it('reports local memory as unavailable in a browser without host access', async () => {
  const { api } = await installApi()
  await expect(api.memory.getSnapshot({ resourceManagerView: true })).resolves.toBeNull()
})
