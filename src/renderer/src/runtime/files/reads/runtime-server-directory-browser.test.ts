import { beforeEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { withoutStrayTrailingSpaceOnHost } from './runtime-server-directory-browser'

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: vi.fn()
}))

const mockCallRuntimeRpc = vi.mocked(callRuntimeRpc)

describe('withoutStrayTrailingSpaceOnHost', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns the path unchanged when there is no trailing whitespace', async () => {
    expect(await withoutStrayTrailingSpaceOnHost('env-1', '/srv/code')).toBe('/srv/code')
    expect(mockCallRuntimeRpc).not.toHaveBeenCalled()
  })

  it('trims trailing whitespace when no environmentId is provided', async () => {
    expect(await withoutStrayTrailingSpaceOnHost(null, '/srv/code ')).toBe('/srv/code')
    expect(mockCallRuntimeRpc).not.toHaveBeenCalled()
  })

  it('keeps the trailing space when the host resolves the spaced directory', async () => {
    mockCallRuntimeRpc.mockResolvedValueOnce({
      resolvedPath: '/srv/code ',
      entries: [],
      pathFlavor: 'posix'
    })

    expect(await withoutStrayTrailingSpaceOnHost('env-1', '/srv/code ')).toBe('/srv/code ')
    expect(mockCallRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'env-1' },
      'files.browseServerDir',
      { path: '/srv/code /' },
      { timeoutMs: 15_000, wake: true }
    )
  })

  it('trims the trailing space when the host falls back to the trimmed directory', async () => {
    mockCallRuntimeRpc.mockResolvedValueOnce({
      resolvedPath: '/srv/code',
      entries: [],
      pathFlavor: 'posix'
    })

    expect(await withoutStrayTrailingSpaceOnHost('env-1', '/srv/code ')).toBe('/srv/code')
  })

  it('trims the trailing space when browsing the host directory throws', async () => {
    mockCallRuntimeRpc.mockRejectedValueOnce(new Error('ENOENT'))

    expect(await withoutStrayTrailingSpaceOnHost('env-1', '/srv/code ')).toBe('/srv/code')
  })
})
