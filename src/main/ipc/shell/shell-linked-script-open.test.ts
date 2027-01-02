import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'

type Handler = (...args: unknown[]) => Promise<unknown>

const { defaultApp, handlers, openPath, runProcess, showItemInFolder } = vi.hoisted(() => ({
  defaultApp: vi.fn<() => Promise<{ path: string }>>(),
  handlers: new Map<string, Handler>(),
  openPath: vi.fn(async () => ''),
  runProcess: vi.fn<(spec: ProcessSpec) => Promise<ProcessResult>>(),
  showItemInFolder: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getApplicationInfoForProtocol: defaultApp },
  BrowserWindow: { fromWebContents: vi.fn() },
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: vi.fn()
  },
  shell: { openPath, showItemInFolder, openExternal: vi.fn() }
}))
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  runProcess
}))

import { registerShellHandlers } from './shell'
import type { ShellCorePort } from './shell-core-port'

const realPlatform = process.platform
let directory = ''
let script = ''

function openFilePath(location?: { line: number; column?: number }): Promise<unknown> | undefined {
  const core: ShellCorePort = {
    getOpenInApplications: () => undefined,
    permitNetworkPaths: async (paths) => paths.map(() => false),
    getSshTarget: () => undefined,
    approveUncHost: () => true
  }
  registerShellHandlers(core, async () => [])
  return handlers.get('shell:openFilePath')?.({}, script, 'local', location)
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  directory = mkdtempSync(join(tmpdir(), 'orca-linked-script-'))
  script = join(directory, 'Users Controller:12.php')
  writeFileSync(script, '<?php\n')
  runProcess.mockResolvedValue({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe.skipIf(realPlatform === 'win32')('linked script open on macOS', () => {
  it('opens a linked script in Winc with --goto only for a valid position', async () => {
    const appPath = '/Applications/My Editor.app'
    defaultApp.mockResolvedValue({ path: appPath })
    runProcess.mockResolvedValue({
      code: 0,
      signal: null,
      stdout: 'com.deeix.winc\n',
      stderr: '',
      timedOut: false
    })

    await expect(openFilePath({ line: 12, column: 4 })).resolves.toBe(true)
    await expect(openFilePath()).resolves.toBe(true)
    await expect(openFilePath({ line: 0 })).resolves.toBe(true)

    const launches = runProcess.mock.calls.filter(([spec]) => spec.program === '/usr/bin/open')
    expect(launches.map(([spec]) => spec.args)).toEqual([
      ['-n', '-g', '-a', appPath, '--args', '--goto', `${script}:12:4`],
      ['-n', '-g', '-a', appPath, '--args', script],
      ['-n', '-g', '-a', appPath, '--args', script]
    ])
    expect(openPath).not.toHaveBeenCalled()
    expect(showItemInFolder).not.toHaveBeenCalled()
  })

  it('reveals a linked script whose default app could run it', async () => {
    defaultApp.mockResolvedValue({ path: '/System/Applications/Utilities/Terminal.app' })
    await expect(openFilePath({ line: 425 })).resolves.toBe(true)
    expect(runProcess.mock.calls.filter(([spec]) => spec.program === '/usr/bin/open')).toEqual([])
    expect(showItemInFolder).toHaveBeenCalledWith(script)
    expect(openPath).not.toHaveBeenCalled()
  })
})
