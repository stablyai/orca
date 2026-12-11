import { once } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import { FD_CLOSING_EXEC_ARGS } from '../../daemon/launch/daemon-fd-closing-exec'
import { appImageAwareRelaunch } from './appimage-aware-relaunch'

const { relaunch, spawnProcess, spawned } = vi.hoisted(() => {
  const children: ChildProcess[] = []
  return {
    relaunch: vi.fn(),
    spawnProcess: vi.fn(),
    spawned: children
  }
})

vi.mock('electron', () => ({ app: { relaunch } }))
vi.mock('@orca/process-host', async (importActual) => {
  const actual = await importActual<typeof ProcessHost>()
  spawnProcess.mockImplementation((...args: Parameters<typeof actual.spawnProcess>) => {
    const child = actual.spawnProcess(...args)
    spawned.push(child)
    return child
  })
  return { spawnProcess }
})

const MOUNT = '/tmp/.mount_orcaAbc'
const original = {
  platform: process.platform,
  execPath: process.execPath,
  resourcesPath: process.resourcesPath,
  env: { ...process.env }
}
let scratch = ''

function simulate(platform: NodeJS.Platform, execPath: string, env: NodeJS.ProcessEnv): void {
  Object.defineProperty(process, 'platform', { value: platform })
  Object.defineProperty(process, 'execPath', { value: execPath })
  process.env = { ...original.env, ...env }
}

beforeEach(() => {
  relaunch.mockReset()
  spawnProcess.mockClear()
  scratch = mkdtempSync(join(tmpdir(), 'orca-appimage-relaunch-'))
})

afterEach(() => {
  for (const child of spawned.splice(0)) {
    child.stdin?.end()
    child.kill()
  }
  Object.defineProperty(process, 'platform', { value: original.platform })
  Object.defineProperty(process, 'execPath', { value: original.execPath })
  Object.defineProperty(process, 'resourcesPath', {
    value: original.resourcesPath,
    configurable: true
  })
  process.env = { ...original.env }
  rmSync(scratch, { recursive: true, force: true })
})

const keepsElectronRelaunch: [
  string,
  NodeJS.Platform,
  string,
  NodeJS.ProcessEnv,
  Electron.RelaunchOptions?
][] = [
  ['an extract-and-run copy', 'linux', '/tmp/appimage_extracted_abc/orca-ide', {}],
  ['a deb install', 'linux', '/opt/Orca/orca-ide', {}],
  ['a mount without APPIMAGE', 'linux', `${MOUNT}/orca-ide`, { APPIMAGE: '' }],
  ['a caller execPath', 'linux', `${MOUNT}/orca-ide`, {}, { execPath: '/opt/Orca/orca-ide' }],
  ['macOS', 'darwin', `${MOUNT}/orca-ide`, {}]
]

it.each(keepsElectronRelaunch)(
  'keeps app.relaunch for %s',
  (_, platform, execPath, env, options) => {
    simulate(platform, execPath, { APPIMAGE: '/home/u/orca.AppImage', ...env })
    relaunch.mockReturnValue(false)

    expect(appImageAwareRelaunch(options)).toBe(false)
    expect(relaunch).toHaveBeenCalledExactlyOnceWith(options)
    expect(spawned).toHaveLength(0)
  }
)

// The helper's POSIX shell only ever runs on Linux.
describe.skipIf(process.platform === 'win32')('FUSE-mounted AppImage', () => {
  let appImage = ''
  let output = ''
  let fdClosingExec = ''

  beforeEach(() => {
    appImage = join(scratch, 'orca.AppImage')
    output = join(scratch, 'relaunched')
    // Stands in for orca-provider-exec, which execs its command in place without inherited fds.
    mkdirSync(join(scratch, 'bin'))
    fdClosingExec = join(scratch, 'bin', 'orca-provider-exec')
    Object.defineProperty(process, 'resourcesPath', { value: scratch, configurable: true })
    writeFileSync(
      appImage,
      `#!/bin/sh\n{ printf '%s\\n' "$@"; printf '%s\\n' "\${APPDIR-unset}" "$PATH"; } > '${output}'\n`
    )
    writeFileSync(
      fdClosingExec,
      `#!/bin/sh\n[ "$1" = ${FD_CLOSING_EXEC_ARGS[0]} ] && [ "$2" = ${FD_CLOSING_EXEC_ARGS[1]} ] || exit 64\nshift 2\nexec "$@"\n`
    )
    chmodSync(appImage, 0o755)
    chmodSync(fdClosingExec, 0o755)
    simulate('linux', `${MOUNT}/orca-ide`, {
      APPIMAGE: appImage,
      APPDIR: MOUNT,
      PATH: `${MOUNT}/usr/bin:/usr/bin:/bin`
    })
  })

  async function exitThisProcess(): Promise<void> {
    const [helper] = spawned
    // Closing stdin stands in for this process exiting.
    helper!.stdin!.end()
    await once(helper!, 'exit')
  }

  it('runs the AppImage file through the fd-closing exec with the original args and a clean env only after this process exits', async () => {
    const args = ['--flag', '/home/u/my repo', `$(touch ${scratch}/injected) "q" *;`]
    expect(appImageAwareRelaunch({ args })).toBe(true)
    expect(relaunch).not.toHaveBeenCalled()
    expect(spawnProcess.mock.calls[0]?.[0]).toMatchObject({
      program: fdClosingExec,
      args: [
        ...FD_CLOSING_EXEC_ARGS,
        '/bin/sh',
        '-c',
        expect.any(String),
        'orca-relaunch',
        appImage,
        ...args
      ]
    })
    // ast-grep-ignore: test-no-real-time-wait -- proving the AppImage has not run yet needs a bounded real-time window
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(existsSync(output)).toBe(false)

    await exitThisProcess()
    expect(readFileSync(output, 'utf8').split('\n')).toEqual([
      ...args,
      'unset',
      '/usr/bin:/bin',
      ''
    ])
    expect(existsSync(join(scratch, 'injected'))).toBe(false)
  })
})
