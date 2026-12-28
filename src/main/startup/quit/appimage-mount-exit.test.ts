import type * as fs from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import type * as DaemonFdClosingExec from '../../daemon/launch/daemon-fd-closing-exec'
import { resolveAppImageRuntimeIdentity } from '../../updater/linux-package/appimage-runtime-identity'
import { installAppImageMountExit } from './appimage-mount-exit'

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
})
