import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as fs from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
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
    '42': { exe: `${MOUNT}/orca-ide` },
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

  it("arms the watcher at startup with the FUSE server's write-paired pipe and main's session", async () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.mocked(resolveLinuxFdClosingExec).mockResolvedValueOnce(undefined)

    await installExitHook(true)

    const [spec] = vi.mocked(spawnProcess).mock.calls[0]
    expect(spec.program).toBe('/bin/sh')
    expect(spec.args?.slice(3)).toEqual([
      '100',
      SESSION,
      `${MOUNT}/orca-ide`,
      `${MOUNT}/chrome_crashpad_handler`
    ])
    // stdin EOF is main's death, so the watcher must be armed before any exit hook runs.
    expect(spec.stdio).toEqual(['pipe', 6, 'ignore'])
    expect(kill).not.toHaveBeenCalled()
  })

  it('closes unrelated descriptors through orca-provider-exec', async () => {
    vi.mocked(resolveLinuxFdClosingExec).mockResolvedValueOnce('/opt/orca/bin/orca-provider-exec')

    await installExitHook(true)

    const [spec] = vi.mocked(spawnProcess).mock.calls[0]
    expect(spec.program).toBe('/opt/orca/bin/orca-provider-exec')
    expect(spec.args?.slice(0, 5)).toEqual([
      ...FD_CLOSING_EXEC_ARGS,
      '/bin/sh',
      '-c',
      MOUNT_KEEPALIVE_SCRIPT
    ])
    expect(spec.stdio).toEqual(['pipe', 6, 'ignore'])
  })

  it('does not arm a watcher when the keepalive pipe is not found', async () => {
    procs = defaultProcs()
    delete procs['50']
    process.execPath = `${MOUNT}/orca-ide`
    vi.mocked(resolveAppImageRuntimeIdentity).mockReturnValue({ appImagePath: APPIMAGE })
    vi.spyOn(process, 'once').mockReturnValue(process)

    await installAppImageMountExit()

    expect(spawnProcess).not.toHaveBeenCalled()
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
  const NONE = '/nonexistent/exe'
  const spawned: ChildProcess[] = []
  let dir = ''
  let mainExe = ''
  let handlerExe = ''
  let session = ''

  beforeAll(() => {
    // Private copies so unrelated sleep processes on the host cannot match.
    dir = mkdtempSync(join(tmpdir(), 'orca-mount-keepalive-'))
    mainExe = join(dir, 'orca-ide')
    handlerExe = join(dir, 'chrome_crashpad_handler')
    for (const exe of [mainExe, handlerExe]) {
      copyFileSync(sleepPath, exe)
      chmodSync(exe, 0o755)
    }
    const stat = readFileSync('/proc/self/stat', 'utf8')
    session = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[3]
  })

  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  afterEach(() => {
    for (const child of spawned.splice(0)) {
      child.kill('SIGKILL')
    }
  })

  // Detached helpers run in their own session, like the daemon and provider supervisors.
  function spawnHelper(program: string, seconds: string, detached = false): ChildProcess {
    const helper = nodeSpawn(program, [seconds], { detached, stdio: 'ignore' })
    spawned.push(helper)
    return helper
  }

  // Empty input closes stdin at once, as main's death does. A watcher still waiting at timeout errors.
  function runWatcher(ticks: number, main: string, handler: string, timeoutMs = 10_000): boolean {
    const result = spawnSync(
      '/bin/sh',
      ['-c', MOUNT_KEEPALIVE_SCRIPT, 'watcher', String(ticks), session, main, handler],
      { env: { PATH: '/usr/bin:/bin' }, input: '', timeout: timeoutMs }
    )
    return result.error === undefined && result.status === 0
  }

  function isLive(pid: number | undefined, exe: string): boolean {
    try {
      // A zombie has no exe link, so only a running helper resolves.
      return realFs.readlinkSync?.(`/proc/${pid}/exe`) === exe
    } catch {
      return false
    }
  }

  it('waits while main lives, however long, and wakes when its pipe closes', async () => {
    const watcher = nodeSpawn(
      '/bin/sh',
      ['-c', MOUNT_KEEPALIVE_SCRIPT, 'watcher', '1', session, NONE, NONE],
      { stdio: ['pipe', 'ignore', 'ignore'] }
    )
    spawned.push(watcher)
    const exited = new Promise<void>((resolve) => watcher.once('exit', () => resolve()))
    // ast-grep-ignore: test-no-real-time-wait -- proving the watcher outlasts a live main needs elapsed time.
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(watcher.exitCode).toBeNull()

    // Same as SIGKILLing main: the kernel closes its end with no exit hook running.
    watcher.stdin?.destroy()
    await exited
    expect(watcher.exitCode).toBe(0)
  })

  it("returns only after main's exe in its session has exited", () => {
    const helper = spawnHelper(mainExe, '0.5')
    expect(runWatcher(50, mainExe, NONE)).toBe(true)
    expect(isLive(helper.pid, mainExe)).toBe(false)
  })

  it('waits for a Crashpad handler outside the session to finish its dump', () => {
    const helper = spawnHelper(handlerExe, '0.5', true)
    expect(runWatcher(50, NONE, handlerExe)).toBe(true)
    expect(isLive(helper.pid, handlerExe)).toBe(false)
  })

  it("ignores main's exe in another session and other exes in main's session", () => {
    const detached = spawnHelper(mainExe, '30', true)
    const unrelated = spawnHelper(sleepPath, '30')
    // Waiting on either would outlast the 3 s timeout before the 10 s deadline.
    expect(runWatcher(100, mainExe, handlerExe, 3_000)).toBe(true)
    expect(isLive(detached.pid, mainExe)).toBe(true)
    expect(isLive(unrelated.pid, sleepPath)).toBe(true)
  })

  it('releases at the deadline without signalling the helper', () => {
    const helper = spawnHelper(mainExe, '30')
    expect(runWatcher(3, mainExe, NONE)).toBe(true)
    expect(isLive(helper.pid, mainExe)).toBe(true)
  })
})
