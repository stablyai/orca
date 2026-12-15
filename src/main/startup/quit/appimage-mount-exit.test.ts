import { spawn as nodeSpawn, spawnSync } from 'node:child_process'
import type * as fs from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import type * as DaemonFdClosingExec from '../../daemon/launch/daemon-fd-closing-exec'
import {
  FD_CLOSING_EXEC_ARGS,
  resolveLinuxFdClosingExec
} from '../../daemon/launch/daemon-fd-closing-exec'
import { resolveAppImageRuntimeIdentity } from '../../updater/linux-package/appimage-runtime-identity'
import { installAppImageMountExit, MOUNT_KEEPALIVE_SCRIPT } from './appimage-mount-exit'

vi.mock('../../daemon/launch/daemon-fd-closing-exec', async (importOriginal) => ({
  ...(await importOriginal<typeof DaemonFdClosingExec>()),
  resolveLinuxFdClosingExec: vi.fn(async () => undefined)
}))

vi.mock('../../updater/linux-package/appimage-runtime-identity', () => ({
  resolveAppImageRuntimeIdentity: vi.fn()
}))

vi.mock('@orca/process-host', () => ({
  spawnProcess: vi.fn(() => ({ once: vi.fn(), unref: vi.fn() }))
}))

const MOUNT = '/tmp/.mount_Orca-abc123'
const APPIMAGE = '/home/u/orca-linux.AppImage'
const SESSION = '700'
type FakeProc = {
  exe?: string
  session?: string
  fds?: Record<string, [link: string, flags: string] | null>
}
const RO = '0100000'
const WO = '0100001'
let procs: Record<string, FakeProc> = {}

function defaultProcs(): Record<string, FakeProc> {
  return {
    self: {
      session: SESSION,
      fds: {
        // Vanished fd mid-scan must not abort scanning later fds.
        '2': null,
        // Unrelated inherited pipe the server also reads from must not match.
        '3': ['pipe:[111]', RO],
        // Leaked pipe where self holds both ends must not match.
        '4': ['pipe:[222]', RO],
        '5': ['pipe:[222]', WO],
        // Real keepalive pipe read end.
        '6': ['pipe:[777]', RO]
      }
    },
    '40': { exe: `${MOUNT}/chrome_crashpad_handler` },
    '41': { exe: '/tmp/.mount_Orca-zzz999/chrome_crashpad_handler' },
    '42': { exe: `${MOUNT}/orca-ide`, session: SESSION },
    // Detached from main's session, like the mount-fallback daemon and provider supervisors.
    '43': { exe: `${MOUNT}/orca-ide`, session: '900' },
    '44': { exe: '/usr/bin/bash', session: SESSION },
    // Sibling AppImage process without /dev/fuse must not be mistaken for the FUSE server.
    '49': {
      exe: APPIMAGE,
      fds: { '3': ['pipe:[111]', WO] }
    },
    // Real AppImage FUSE server holding /dev/fuse and the keepalive pipe write end.
    '50': {
      exe: APPIMAGE,
      fds: {
        '2': null,
        '3': ['pipe:[111]', RO],
        '4': ['pipe:[222]', WO],
        '5': ['pipe:[777]', WO],
        '6': ['/dev/fuse', '0100002']
      }
    }
  }
}

function enoent(): never {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
}

function readProcDir(dir: string): string[] {
  if (dir === '/proc') {
    return Object.keys(procs)
  }
  const [, , pid] = dir.split('/')
  return Object.keys(procs[pid]?.fds ?? enoent())
}

function readProcLink(path: string): string {
  const [, , pid, kind, fd] = path.split('/')
  const proc = procs[pid] ?? enoent()
  if (kind === 'exe') {
    return proc.exe ?? enoent()
  }
  return proc.fds?.[fd]?.[0] ?? enoent()
}

function readProcFile(path: string): string {
  const [, , pid, kind, fd] = path.split('/')
  const proc = procs[pid] ?? enoent()
  if (kind === 'stat') {
    return `${pid} (orca ide) S 1 1 ${proc.session ?? enoent()} 0`
  }
  return `pos:\t0\nflags:\t${proc.fds?.[fd]?.[1] ?? enoent()}\n`
}

const realFs = vi.hoisted(
  (): {
    readlinkSync?: typeof fs.readlinkSync
    realpathSync?: typeof fs.realpathSync
  } => ({})
)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  realFs.readlinkSync = actual.readlinkSync
  realFs.realpathSync = actual.realpathSync
  return {
    ...actual,
    readdirSync: vi.fn((dir: string) => readProcDir(dir)),
    readlinkSync: vi.fn((path: string) => readProcLink(path)),
    readFileSync: vi.fn((path: string) => readProcFile(path)),
    statSync: vi.fn((path: string) => ({ dev: path === MOUNT ? 2 : 1 }))
  }
})

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fsPromises>()),
  readdir: vi.fn(async (dir: string) => readProcDir(dir)),
  readlink: vi.fn(async (path: string) => readProcLink(path)),
  readFile: vi.fn(async (path: string) => readProcFile(path)),
  realpath: vi.fn(async (path: string) => path),
  // Only the FUSE mount root sits on its own device.
  stat: vi.fn(async (path: string) => ({ dev: path === MOUNT ? 2 : 1 }))
}))

describe('installAppImageMountExit', () => {
  const originalExecPath = process.execPath

  afterEach(() => {
    process.execPath = originalExecPath
    vi.mocked(spawnProcess).mockClear()
    vi.restoreAllMocks()
  })

  async function installExitHook(
    isAppImage: boolean,
    execPath = `${MOUNT}/orca-ide`
  ): Promise<(() => void) | undefined> {
    procs = defaultProcs()
    process.execPath = execPath
    vi.mocked(resolveAppImageRuntimeIdentity).mockReturnValue(
      isAppImage ? { appImagePath: APPIMAGE } : null
    )
    const once = vi.spyOn(process, 'once').mockReturnValue(process)
    const off = vi.spyOn(process, 'off').mockReturnValue(process)
    await installAppImageMountExit()
    const handler = once.mock.calls.find(([event]) => event === 'exit')?.[1]
    if (handler && off.mock.calls.some(([event, fn]) => event === 'exit' && fn === handler)) {
      return undefined
    }
    return handler
  }

  it('SIGKILLs only this launch Crashpad handler', async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)

    ;(await installExitHook(true))?.()

    expect(kill.mock.calls).toEqual([[40, 'SIGKILL']])
  })

  it('SIGKILLs Crashpad even if preflight exits synchronously before async discovery finishes', async () => {
    procs = defaultProcs()
    process.execPath = `${MOUNT}/orca-ide`
    vi.mocked(resolveAppImageRuntimeIdentity).mockReturnValue({ appImagePath: APPIMAGE })
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const once = vi.spyOn(process, 'once').mockReturnValue(process)
    const pending = installAppImageMountExit()
    const handler = once.mock.calls.find(([event]) => event === 'exit')?.[1]
    expect(handler).toBeDefined()

    // Invoke synchronously before awaiting the async discovery promise.
    handler?.()
    await pending

    expect(kill.mock.calls).toEqual([[40, 'SIGKILL']])
  })

  it('does not SIGKILL Crashpad on early synchronous exit under extract-and-run', async () => {
    procs = defaultProcs()
    process.execPath = '/tmp/appimage_extracted_0123abcd/orca-ide'
    vi.mocked(resolveAppImageRuntimeIdentity).mockReturnValue({ appImagePath: APPIMAGE })
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    const once = vi.spyOn(process, 'once').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)
    const pending = installAppImageMountExit()
    const handler = once.mock.calls.find(([event]) => event === 'exit')?.[1]

    handler?.()
    await pending

    expect(kill.mock.calls).toEqual([])
  })

  it("lends the FUSE server's write-paired pipe to a watcher of main-session helpers only", async () => {
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.mocked(resolveLinuxFdClosingExec).mockResolvedValueOnce(undefined)

    ;(await installExitHook(true))?.()

    const [spec] = vi.mocked(spawnProcess).mock.calls[0]
    expect(spec.args?.slice(4)).toEqual([`42=${MOUNT}/orca-ide`])
    expect(spec.stdio).toEqual(['ignore', 'ignore', 'ignore', 6])
  })

  it('closes unrelated descriptors through orca-provider-exec while keeping the keepalive pipe off stdin', async () => {
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.mocked(resolveLinuxFdClosingExec).mockResolvedValueOnce('/opt/orca/bin/orca-provider-exec')

    ;(await installExitHook(true))?.()

    const [spec] = vi.mocked(spawnProcess).mock.calls[0]
    expect(spec.program).toBe('/opt/orca/bin/orca-provider-exec')
    expect(spec.args?.slice(0, 3)).toEqual([...FD_CLOSING_EXEC_ARGS, '/bin/sh'])
    expect(spec.args?.[4]).toBe(`exec 3<&0 </dev/null\n${MOUNT_KEEPALIVE_SCRIPT}`)
    expect(spec.args?.slice(7)).toEqual([`42=${MOUNT}/orca-ide`])
    expect(spec.stdio).toEqual([6, 'ignore', 'ignore'])
  })

  // Installed deb/rpm handler binaries are shared across launches and must never match.
  it('does not hook exit outside a validated AppImage', async () => {
    expect(await installExitHook(false)).toBeUndefined()
  })

  it('does not hook exit under extract-and-run, whose dir is shared across launches', async () => {
    expect(await installExitHook(true, '/tmp/appimage_extracted_0123abcd/orca-ide')).toBeUndefined()
  })
})

describe.runIf(process.platform === 'linux')('MOUNT_KEEPALIVE_SCRIPT', () => {
  // These run the real script against real processes, so they need the unmocked fs.
  const sleepPath = realFs.realpathSync?.('/bin/sleep') ?? '/bin/sleep'

  // A watcher still waiting when spawnSync's timeout fires reports an error.
  function runWatcher(ticks: number, helpers: string[], timeoutMs = 10_000): boolean {
    const result = spawnSync(
      '/bin/sh',
      ['-c', MOUNT_KEEPALIVE_SCRIPT, 'watcher', String(ticks), ...helpers],
      { env: { PATH: '/usr/bin:/bin' }, timeout: timeoutMs }
    )
    return result.error === undefined && result.status === 0
  }

  function isLive(pid: number | undefined): boolean {
    try {
      // A zombie has no exe link, so only a running helper resolves.
      return realFs.readlinkSync?.(`/proc/${pid}/exe`) === sleepPath
    } catch {
      return false
    }
  }

  it('returns only after the helper it waits on has exited', () => {
    const helper = nodeSpawn(sleepPath, ['0.5'])
    expect(runWatcher(50, [`${helper.pid}=${sleepPath}`])).toBe(true)
    expect(isLive(helper.pid)).toBe(false)
  })

  it('releases at the deadline without signalling the helper', () => {
    const helper = nodeSpawn(sleepPath, ['30'])
    try {
      expect(runWatcher(3, [`${helper.pid}=${sleepPath}`])).toBe(true)
      expect(isLive(helper.pid)).toBe(true)
    } finally {
      helper.kill('SIGKILL')
    }
  })

  it('ignores a pid whose exe differs', () => {
    // Waiting on it would outlast the 50-tick deadline's 2s timeout.
    expect(runWatcher(50, [`${process.pid}=${sleepPath}`], 2_000)).toBe(true)
  })
})
