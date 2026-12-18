import { afterEach, describe, expect, it, vi } from 'vitest'
import { appendAgentFallbackDirsToChildPath } from './managed-agent-cli-registry'

const peekCachedCodexAppBinDirectoryMock = vi.hoisted(() => vi.fn())

vi.mock('../../shared/shell/command-resolution/codex-app-launcher', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../shared/shell/command-resolution/codex-app-launcher')>()
  return {
    ...actual,
    peekCachedCodexAppBinDirectory: (...args: unknown[]) =>
      peekCachedCodexAppBinDirectoryMock(...args)
  }
})

describe('appendAgentFallbackDirsToChildPath Windows environment variable casing', () => {
  afterEach(() => {
    peekCachedCodexAppBinDirectoryMock.mockReset()
  })

  it('reads mixed-case UserProfile on Windows', () => {
    peekCachedCodexAppBinDirectoryMock.mockReturnValue(null)
    appendAgentFallbackDirsToChildPath({ UserProfile: 'C:\\Users\\Alice' }, 'win32', {
      includeCodexAppFallback: true
    })
    expect(peekCachedCodexAppBinDirectoryMock).toHaveBeenCalledWith('win32', 'C:\\Users\\Alice')
  })

  it('reads lowercase userprofile on Windows', () => {
    peekCachedCodexAppBinDirectoryMock.mockReturnValue(null)
    appendAgentFallbackDirsToChildPath({ userprofile: 'C:\\Users\\Bob' }, 'win32', {
      includeCodexAppFallback: true
    })
    expect(peekCachedCodexAppBinDirectoryMock).toHaveBeenCalledWith('win32', 'C:\\Users\\Bob')
  })

  it('reads mixed-case Home when UserProfile is absent on Windows', () => {
    peekCachedCodexAppBinDirectoryMock.mockReturnValue(null)
    appendAgentFallbackDirsToChildPath({ Home: 'C:\\Users\\Charlie' }, 'win32', {
      includeCodexAppFallback: true
    })
    expect(peekCachedCodexAppBinDirectoryMock).toHaveBeenCalledWith('win32', 'C:\\Users\\Charlie')
  })

  it('prefers exact-case USERPROFILE over differently-cased UserProfile on Windows', () => {
    peekCachedCodexAppBinDirectoryMock.mockReturnValue(null)
    appendAgentFallbackDirsToChildPath(
      { UserProfile: 'C:\\Users\\Lower', USERPROFILE: 'C:\\Users\\Upper' },
      'win32',
      { includeCodexAppFallback: true }
    )
    expect(peekCachedCodexAppBinDirectoryMock).toHaveBeenCalledWith('win32', 'C:\\Users\\Upper')
  })

  it('keeps HOME exact-case on POSIX platforms', () => {
    peekCachedCodexAppBinDirectoryMock.mockReturnValue(null)
    appendAgentFallbackDirsToChildPath(
      { HOME: '/Users/alice', home: '/Users/wrong' },
      'darwin',
      { includeCodexAppFallback: true }
    )
    expect(peekCachedCodexAppBinDirectoryMock).toHaveBeenCalledWith('darwin', '/Users/alice')
  })
})
