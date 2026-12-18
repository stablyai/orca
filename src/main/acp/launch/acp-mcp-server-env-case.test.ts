import { afterEach, describe, expect, it, vi } from 'vitest'
import { withAbsoluteMcpCommands } from './acp-mcp-server'

const resolveExecutableCommandAsyncMock = vi.hoisted(() => vi.fn())

vi.mock('../../../shared/shell/command-resolution/node-cli-command-async-resolution', () => ({
  resolveExecutableCommandAsync: (...args: unknown[]) => resolveExecutableCommandAsyncMock(...args)
}))

describe('withAbsoluteMcpCommands Windows environment variable casing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    resolveExecutableCommandAsyncMock.mockReset()
  })

  it('passes mixed-case UserProfile as homePath on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    resolveExecutableCommandAsyncMock.mockResolvedValue('C:\\Users\\Alice\\bin\\mcp.cmd')

    const result = await withAbsoluteMcpCommands(
      [{ name: 'tools', command: '~/bin/mcp', args: [], env: [] }],
      { UserProfile: 'C:\\Users\\Alice' },
      'C:\\repo'
    )

    expect(result).toEqual([
      { name: 'tools', command: 'C:\\Users\\Alice\\bin\\mcp.cmd', args: [], env: [] }
    ])
    expect(resolveExecutableCommandAsyncMock).toHaveBeenCalledWith('~/bin/mcp', {
      pathEnv: undefined,
      homePath: 'C:\\Users\\Alice'
    })
  })

  it('passes lowercase userprofile as homePath on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    resolveExecutableCommandAsyncMock.mockResolvedValue('C:\\Users\\Bob\\bin\\mcp.cmd')

    await withAbsoluteMcpCommands(
      [{ name: 'tools', command: '~/bin/mcp', args: [], env: [] }],
      { userprofile: 'C:\\Users\\Bob' },
      'C:\\repo'
    )

    expect(resolveExecutableCommandAsyncMock).toHaveBeenCalledWith('~/bin/mcp', {
      pathEnv: undefined,
      homePath: 'C:\\Users\\Bob'
    })
  })

  it('prefers exact-case USERPROFILE over differently-cased UserProfile on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    resolveExecutableCommandAsyncMock.mockResolvedValue('C:\\Users\\Upper\\bin\\mcp.cmd')

    await withAbsoluteMcpCommands(
      [{ name: 'tools', command: '~/bin/mcp', args: [], env: [] }],
      { UserProfile: 'C:\\Users\\Lower', USERPROFILE: 'C:\\Users\\Upper' },
      'C:\\repo'
    )

    expect(resolveExecutableCommandAsyncMock).toHaveBeenCalledWith('~/bin/mcp', {
      pathEnv: undefined,
      homePath: 'C:\\Users\\Upper'
    })
  })

  it('keeps HOME exact-case on POSIX platforms', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    resolveExecutableCommandAsyncMock.mockResolvedValue('/Users/alice/bin/mcp')

    await withAbsoluteMcpCommands(
      [{ name: 'tools', command: '~/bin/mcp', args: [], env: [] }],
      { HOME: '/Users/alice', home: '/Users/wrong' },
      '/repo'
    )

    expect(resolveExecutableCommandAsyncMock).toHaveBeenCalledWith('~/bin/mcp', {
      pathEnv: undefined,
      homePath: '/Users/alice'
    })
  })
})
