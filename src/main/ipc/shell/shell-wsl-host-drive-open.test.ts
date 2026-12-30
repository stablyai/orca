import type * as FsPromises from 'node:fs/promises'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as AsarTransparentFs from '../../filesystem/asar-transparent-fs'
import type * as BackgroundDistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import type * as LinkedFileInspection from './linked-file-inspection'

const {
  inspectLinkedFile,
  launch,
  lstat,
  openPath,
  reveal,
  running,
  runProcess,
  statWithoutArchiveLock
} = vi.hoisted(() => ({
  inspectLinkedFile: vi.fn(async () => 'open'),
  launch: vi.fn(async (_spec: { spawnArgs: string[] }) => {}),
  lstat: vi.fn<() => Promise<{ isSymbolicLink: () => boolean }>>(async () => ({
    isSymbolicLink: () => false
  })),
  openPath: vi.fn(async (_path: string) => ''),
  reveal: vi.fn(),
  running: vi.fn<() => Promise<boolean>>(),
  runProcess: vi.fn<(run: { args: string[] }) => Promise<{ code: number; stdout: string }>>(),
  statWithoutArchiveLock: vi.fn<
    () => Promise<{ isFile: () => boolean; isDirectory: () => boolean }>
  >(async () => ({ isFile: () => true, isDirectory: () => false }))
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FsPromises>()),
  lstat
}))

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  shell: { showItemInFolder: reveal, openExternal: vi.fn(), openPath },
  BrowserWindow: { fromWebContents: vi.fn() },
  app: { getPath: () => 'C:\\Users\\me\\AppData\\Roaming\\Orca' }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({ recordForEnvironment: async () => ({ distro: 'Ubuntu' }) })
}))
vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof BackgroundDistroGate>()),
  isWslDistroRunningForBackgroundWork: running
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcess
}))
vi.mock('../../external-editors/default-app-location-open', () => ({
  openPathInDefaultApp: (path: string) => openPath(path)
}))
vi.mock('../../external-editors/external-editor-launch', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  launchExternalEditor: launch
}))
vi.mock('./linked-file-inspection', async (importOriginal) => ({
  ...(await importOriginal<typeof LinkedFileInspection>()),
  inspectLinkedFile
}))
vi.mock('../../filesystem/asar-transparent-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof AsarTransparentFs>()),
  statWithoutArchiveLock
}))

import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerShellHandlers } from './shell'
import type { ShellCorePort } from './shell-core-port'

const SHARE = '\\\\wsl.localhost\\Ubuntu\\mnt\\d\\App\\a.md'
const VS_CODE = 'C:\\Code\\bin\\code.cmd'
const NOTEPAD = 'C:\\Tools\\notepad++.exe'
const handlers = new Map<string, IpcHandleListener>()
const invoke = (channel: string, ...args: unknown[]): unknown =>
  Reflect.apply(handlers.get(channel)!, undefined, [{}, ...args])
const open = () => invoke('shell:openFilePath', '/mnt/d/App/a.md', 'runtime:wsl-ubuntu')
const realPlatform = process.platform

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  inspectLinkedFile.mockResolvedValue('open')
  lstat.mockResolvedValue({ isSymbolicLink: () => false })
  statWithoutArchiveLock.mockResolvedValue({ isFile: () => true, isDirectory: () => false })
  running.mockResolvedValue(true)
  runProcess.mockResolvedValue({ code: 0, stdout: 'D:\\App\\a.md\n' })
  const ipc: IpcHandleRegistrar = {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  }
  const core: ShellCorePort = {
    getOpenInApplications: () => [
      { id: 'vscode', label: 'VS Code', command: VS_CODE },
      { id: 'notepad', label: 'Notepad++', command: NOTEPAD }
    ],
    permitNetworkPaths: async (paths) => paths.map(() => false),
    getSshTarget: () => undefined,
    approveUncHost: () => true
  }
  registerShellHandlers(core, async () => [], ipc)
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.clearAllMocks()
})

it('opens a WSL file on a mounted Windows drive by the drive path its distro names', async () => {
  await expect(open()).resolves.toBe(true)
  expect(openPath).toHaveBeenCalledWith('D:\\App\\a.md')
})

it('reveals a link itself, though wslpath names the file it points to', async () => {
  runProcess.mockImplementation(async ({ args }) => ({
    code: 0,
    stdout: args.at(-1) === '/mnt/d/App' ? 'D:\\App\n' : 'D:\\Other\\real.md\n'
  }))
  await expect(
    invoke('shell:openInFileManager', '/mnt/d/App/a.md', 'runtime:wsl-ubuntu')
  ).resolves.toEqual({
    ok: true
  })
  expect(reveal).toHaveBeenCalledWith('D:\\App\\a.md')
})

it('keeps the share path when the distro mounts no drive there', async () => {
  runProcess.mockResolvedValue({ code: 0, stdout: `${SHARE}\n` })
  await expect(open()).resolves.toBe(true)
  expect(openPath).toHaveBeenCalledWith(SHARE)
})

it('never runs a command in a stopped distro to find the drive', async () => {
  running.mockResolvedValue(false)
  await expect(open()).resolves.toBe(true)
  expect(runProcess).not.toHaveBeenCalled()
})

it.each([
  [VS_CODE, ['--remote', 'wsl+Ubuntu', '/mnt/d/App/a.md']],
  [NOTEPAD, ['D:\\App\\a.md']]
])('opens it in %s', async (command, args) => {
  const request = { path: '/mnt/d/App/a.md', ownerHostId: 'runtime:wsl-ubuntu', command }
  await expect(invoke('shell:openInExternalEditor', request)).resolves.toEqual({
    ok: true
  })
  expect(launch.mock.calls[0]?.[0].spawnArgs).toEqual(args)
})

it('opens an extensionless WSL file as a file in VS Code', async () => {
  runProcess.mockResolvedValue({ code: 0, stdout: 'D:\\App\\Makefile\n' })
  const request = {
    path: '/mnt/d/App/Makefile',
    ownerHostId: 'runtime:wsl-ubuntu',
    command: VS_CODE
  }
  await expect(invoke('shell:openInExternalEditor', request)).resolves.toEqual({ ok: true })
  expect(launch.mock.calls[0]?.[0].spawnArgs).toEqual([
    '--remote',
    'wsl+Ubuntu',
    '--goto',
    '/mnt/d/App/Makefile'
  ])
})

it('opens a WSL project directory directly via shell.openPath using its Windows drive path', async () => {
  statWithoutArchiveLock.mockResolvedValue({ isFile: () => false, isDirectory: () => true })
  runProcess.mockResolvedValue({ code: 0, stdout: 'D:\\App\n' })
  await expect(invoke('shell:openDirectory', '/mnt/d/App', 'runtime:wsl-ubuntu')).resolves.toEqual({
    ok: true
  })
  expect(openPath).toHaveBeenCalledWith('D:\\App')
  expect(reveal).not.toHaveBeenCalled()
})

it('refuses shell:openDirectory for non-directory files and remote hosts', async () => {
  const localFile = resolve('App', 'file.txt')
  await expect(invoke('shell:openDirectory', localFile, 'local')).resolves.toEqual({
    ok: false,
    reason: 'not-found'
  })
  await expect(invoke('shell:openDirectory', '/srv/app', 'ssh:box')).resolves.toEqual({
    ok: false,
    reason: 'remote-runtime-unsupported'
  })
  expect(openPath).not.toHaveBeenCalled()
})

it('opens ordinary dotted directories like project.ts directly via shell.openPath', async () => {
  statWithoutArchiveLock.mockResolvedValue({ isFile: () => false, isDirectory: () => true })
  const dottedDir = resolve('code', 'project.ts')
  await expect(invoke('shell:openDirectory', dottedDir, 'local')).resolves.toEqual({
    ok: true
  })
  expect(openPath).toHaveBeenCalledWith(dottedDir)
  expect(reveal).not.toHaveBeenCalled()
})

it('reveals launchable bundle directories instead of executing them in shell:openDirectory', async () => {
  statWithoutArchiveLock.mockResolvedValue({ isFile: () => false, isDirectory: () => true })
  const bundleDir = resolve('Apps', 'Demo.app')
  await expect(invoke('shell:openDirectory', bundleDir, 'local')).resolves.toEqual({
    ok: true
  })
  expect(reveal).toHaveBeenCalledWith(bundleDir)
  expect(openPath).not.toHaveBeenCalled()
})

it('reveals a directory when lstat fails instead of opening it directly', async () => {
  statWithoutArchiveLock.mockResolvedValue({ isFile: () => false, isDirectory: () => true })
  lstat.mockRejectedValueOnce(new Error('EACCES'))
  const dir = resolve('code', 'project')
  await expect(invoke('shell:openDirectory', dir, 'local')).resolves.toEqual({
    ok: true
  })
  expect(reveal).toHaveBeenCalledWith(dir)
  expect(openPath).not.toHaveBeenCalled()
})
