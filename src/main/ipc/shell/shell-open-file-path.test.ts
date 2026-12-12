import { normalize } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const mocks = vi.hoisted(() => ({
  showItemInFolder: vi.fn(),
  openExternal: vi.fn(),
  openPathInDefaultApp: vi.fn(),
  inspectLinkedFile: vi.fn(),
  statWithoutArchiveLock: vi.fn(),
  resolveWindowsPathAccess: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  ipcMain: { handle: vi.fn() },
  shell: {
    showItemInFolder: mocks.showItemInFolder,
    openExternal: mocks.openExternal
  }
}))

vi.mock('../../external-editors/default-app-location-open', () => ({
  openPathInDefaultApp: mocks.openPathInDefaultApp
}))

vi.mock('./linked-file-inspection', () => ({
  inspectLinkedFile: mocks.inspectLinkedFile
}))

vi.mock('../../filesystem/asar-transparent-fs', () => ({
  statWithoutArchiveLock: mocks.statWithoutArchiveLock
}))

vi.mock('../../windows/windows-path-access-host', () => ({
  resolveWindowsPathAccess: mocks.resolveWindowsPathAccess
}))

vi.mock('./forwarded-url-open-handler', () => ({
  registerForwardedUrlOpenHandler: vi.fn()
}))

vi.mock('./shell-path-existence-handlers', () => ({
  registerShellPathExistenceHandlers: vi.fn()
}))

vi.mock('./shell-unc-confirmation-handler', () => ({
  registerShellUncConfirmationHandler: vi.fn()
}))

import { registerShellHandlers } from './shell'

type ShellHandlerStoreArg = Parameters<typeof registerShellHandlers>[0]

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron IpcMainInvokeEvent stub for handler unit test
const FAKE_IPC_EVENT = {} as IpcMainInvokeEvent

function setupHandlers(): Map<string, IpcHandleListener> {
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  }
  const storeStub = {
    getSshTarget: () => undefined,
    getSettings: () => ({ openInApplications: undefined, allowedUncHosts: [] }),
    getRepos: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ShellHandlerStore stub for shell:openFilePath unit test
  const store = storeStub as unknown as ShellHandlerStoreArg
  registerShellHandlers(store, async () => [], ipc)
  return handlers
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.statWithoutArchiveLock.mockResolvedValue({})
  mocks.openPathInDefaultApp.mockResolvedValue('')
  mocks.inspectLinkedFile.mockResolvedValue('open')
  mocks.resolveWindowsPathAccess.mockImplementation(async (ownerHostId: unknown) => {
    if (ownerHostId === 'runtime:wsl%3Aubuntu') {
      return {
        wslDistro: 'Ubuntu',
        toWindows: (linuxPath: string) =>
          linuxPath.startsWith('/')
            ? `\\\\wsl.localhost\\Ubuntu${linuxPath.replace(/\//g, '\\')}`
            : null,
        fromWindows: () => null
      }
    }
    return null
  })
})

describe('shell:openFilePath (#55219 WSL runtime owner)', () => {
  it('resolves a WSL runtime Linux path to \\\\wsl.localhost and opens it with the default app', async () => {
    const handlers = setupHandlers()
    const openFilePath = handlers.get('shell:openFilePath')
    expect(openFilePath).toBeDefined()

    const opened = await openFilePath!(
      FAKE_IPC_EVENT,
      '/tmp/claude-1000/scratchpad/report.html',
      'runtime:wsl%3Aubuntu',
      { line: 12, column: 3 }
    )

    expect(opened).toBe(true)
    expect(mocks.resolveWindowsPathAccess).toHaveBeenCalledWith('runtime:wsl%3Aubuntu')
    expect(mocks.inspectLinkedFile).toHaveBeenCalledWith(
      '\\\\wsl.localhost\\Ubuntu\\tmp\\claude-1000\\scratchpad\\report.html'
    )
    expect(mocks.openPathInDefaultApp).toHaveBeenCalledWith(
      '\\\\wsl.localhost\\Ubuntu\\tmp\\claude-1000\\scratchpad\\report.html',
      { line: 12, column: 3 }
    )
    expect(mocks.showItemInFolder).not.toHaveBeenCalled()
  })

  it('still fails closed to File Explorer reveal for launchable or script files on a WSL runtime', async () => {
    mocks.inspectLinkedFile.mockResolvedValue('view-as-text')
    const handlers = setupHandlers()
    const openFilePath = handlers.get('shell:openFilePath')!

    const handled = await openFilePath(FAKE_IPC_EVENT, '/tmp/build.sh', 'runtime:wsl%3Aubuntu')

    expect(handled).toBe(true)
    expect(mocks.showItemInFolder).toHaveBeenCalledWith('\\\\wsl.localhost\\Ubuntu\\tmp\\build.sh')
    expect(mocks.openPathInDefaultApp).not.toHaveBeenCalled()
  })

  it('refuses non-WSL remote runtimes, SSH owners, and non-Windows platforms', async () => {
    const handlers = setupHandlers()
    const openFilePath = handlers.get('shell:openFilePath')!

    expect(await openFilePath(FAKE_IPC_EVENT, '/tmp/report.html', 'runtime:remote-1')).toBe(false)
    expect(await openFilePath(FAKE_IPC_EVENT, '/tmp/report.html', 'ssh:prod')).toBe(false)

    mocks.resolveWindowsPathAccess.mockResolvedValueOnce(null)
    expect(await openFilePath(FAKE_IPC_EVENT, '/tmp/report.html', 'runtime:wsl%3Aubuntu')).toBe(
      false
    )
    expect(mocks.openPathInDefaultApp).not.toHaveBeenCalled()
  })

  it('continues opening local paths directly', async () => {
    const handlers = setupHandlers()
    const openFilePath = handlers.get('shell:openFilePath')!

    const opened = await openFilePath(FAKE_IPC_EVENT, '/tmp/local-doc.txt', 'local')

    expect(opened).toBe(true)
    expect(mocks.openPathInDefaultApp).toHaveBeenCalledWith(
      normalize('/tmp/local-doc.txt'),
      undefined
    )
  })
})
