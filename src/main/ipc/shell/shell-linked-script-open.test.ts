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

const realPlatform = process.platform
let directory = ''
let script = ''

function openFilePath(location?: { line: number }): Promise<unknown> | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these store members.
  const store = {
    getSettings: () => ({ allowedUncHosts: [] }),
    getRepos: () => [],
    getSshTarget: () => undefined
  } as unknown as Parameters<typeof registerShellHandlers>[0]
  registerShellHandlers(store, async () => [])
  return handlers.get('shell:openFilePath')?.({}, script, 'local', location)
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  directory = mkdtempSync(join(tmpdir(), 'orca-linked-script-'))
  script = join(directory, 'UsersController.php')
  writeFileSync(script, '<?php\n')
  runProcess.mockResolvedValue({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false })
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  rmSync(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe.skipIf(realPlatform === 'win32')('linked script open on macOS', () => {
  it('opens a linked script at its line in a known code editor', async () => {
    defaultApp.mockResolvedValue({ path: '/Applications/Cursor.app' })
    await expect(openFilePath({ line: 425 })).resolves.toBe(true)
    expect(runProcess.mock.lastCall?.[0]).toMatchObject({
      program: '/usr/bin/open',
      args: ['-n', '-g', '-a', '/Applications/Cursor.app', '--args', '--goto', `${script}:425`]
    })
    expect(showItemInFolder).not.toHaveBeenCalled()
  })

  it('opens a linked script without a line as a bare path', async () => {
    defaultApp.mockResolvedValue({ path: '/Applications/Cursor.app' })
    await expect(openFilePath()).resolves.toBe(true)
    expect(runProcess.mock.lastCall?.[0].args?.slice(-2)).toEqual(['--args', script])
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
