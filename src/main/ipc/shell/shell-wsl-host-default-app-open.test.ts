import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as AsarTransparentFs from '../../filesystem/asar-transparent-fs'

const { openPath, statCalls, recordForEnvironment } = vi.hoisted(() => ({
  openPath: vi.fn(async (_path: string) => ''),
  statCalls: new Array<string>(),
  recordForEnvironment: vi.fn(async (environmentId: string) =>
    environmentId === 'wsl-ubuntu' ? { distro: 'Ubuntu' } : null
  )
}))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: { showItemInFolder: vi.fn(), openExternal: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
  app: { getPath: () => 'C:\\Users\\me\\AppData\\Roaming\\Orca' }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({ recordForEnvironment })
}))
vi.mock('../../external-editors/default-app-location-open', () => ({
  openPathInDefaultApp: (path: string) => openPath(path)
}))
vi.mock('./linked-file-inspection', () => ({ inspectLinkedFile: vi.fn(async () => 'open') }))
vi.mock('../../filesystem/asar-transparent-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof AsarTransparentFs>()),
  statWithoutArchiveLock: vi.fn(async (path: string) => {
    statCalls.push(path)
    return { isFile: () => true, isDirectory: () => false }
  })
}))

import { registerShellHandlers } from './shell'

type Handler = (...args: unknown[]) => Promise<unknown>

function openFilePathHandler(): Handler {
  const handlers = new Map<string, Handler>()
  const ipc = { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these store members.
  const store = {
    getSettings: () => ({ allowedUncHosts: [] }),
    getRepos: () => [],
    getSshTarget: () => undefined
  } as unknown as Parameters<typeof registerShellHandlers>[0]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a registrar only needs handle.
  const registrar = ipc as unknown as Parameters<typeof registerShellHandlers>[2]
  registerShellHandlers(store, async () => [], registrar)
  const handler = handlers.get('shell:openFilePath')
  if (!handler) {
    throw new Error('shell:openFilePath was not registered')
  }
  return handler
}

const realPlatform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  openPath.mockClear()
  statCalls.length = 0
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
})

describe('shell:openFilePath for a WSL host file (#63251)', () => {
  it('opens the host’s Linux path through its distro share on this computer', async () => {
    const open = openFilePathHandler()
    await expect(open({}, '/home/me/repo/notes.md', 'runtime:wsl-ubuntu')).resolves.toBe(true)
    expect(openPath).toHaveBeenCalledWith('\\\\wsl.localhost\\Ubuntu\\home\\me\\repo\\notes.md')
  })

  it('uses a native drive path for a WSL-mounted Windows file without accepting traversal', async () => {
    const open = openFilePathHandler()
    await expect(open({}, '/mnt/c/Project Files/notes.md', 'runtime:wsl-ubuntu')).resolves.toBe(
      true
    )
    expect(statCalls).toEqual([String.raw`C:\Project Files\notes.md`])
    await expect(open({}, '/mnt/c/../notes.md', 'runtime:wsl-ubuntu')).resolves.toBe(false)
  })

  it('refuses a server this computer does not run as a WSL host, touching nothing', async () => {
    const open = openFilePathHandler()
    await expect(open({}, '/home/me/repo/notes.md', 'runtime:paired-server')).resolves.toBe(false)
    expect(openPath).not.toHaveBeenCalled()
    expect(statCalls).toEqual([])
  })

  it('refuses an SSH owner and a missing owner', async () => {
    const open = openFilePathHandler()
    await expect(open({}, '/home/me/repo/notes.md', 'ssh:box')).resolves.toBe(false)
    await expect(open({}, '/home/me/repo/notes.md', undefined)).resolves.toBe(false)
    expect(openPath).not.toHaveBeenCalled()
  })
})
