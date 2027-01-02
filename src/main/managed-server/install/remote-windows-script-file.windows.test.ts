import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { powerShellScriptFileCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import {
  windowsInstallLockStaleProbeCommand,
  windowsStealInstallLockScript
} from './install-lock/remote-install-lock-commands'
import { withRuntimeStoreLock } from './node-runtime/remote-node-runtime-store-lock'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { unusedSshConnection } from '../testing/managed-host-transport.test-fixture'

vi.mock('../../ssh/remote-exec/remote-exec-command', async (importOriginal) => ({
  ...(await importOriginal<typeof ExecCommandModule>()),
  execCommand: vi.fn()
}))

const POWERSHELL = 'powershell.exe'
const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function stage(): string {
  const directory = mkdtempSync(join(tmpdir(), 'orca script file '))
  directories.push(directory)
  return directory
}

// The encoded command line holds no spaces beyond its argument separators.
async function run(command: string): Promise<{ code: number | null; lines: string[] }> {
  const result = await runProcess({ program: POWERSHELL, args: command.split(' ').slice(1) })
  return { code: result.code, lines: result.stdout.trim().split(/\r?\n/) }
}

async function runScriptFile(directory: string, script: string): ReturnType<typeof run> {
  const scriptPath = join(directory, 'orca-script-test.txt')
  writeFileSync(scriptPath, script)
  const result = await run(powerShellScriptFileCommand(scriptPath))
  expect(existsSync(scriptPath)).toBe(false)
  return result
}

// Why native: scope, `exit` and the lock's file-system races only exist in a real PowerShell.
describe.skipIf(process.platform !== 'win32')('Windows script file, run for real', () => {
  it('takes a stale install lock, and only a stale one', async () => {
    const directory = stage()
    const lock = join(directory, 'install.lock')
    const owner = { fileName: '.owner-token', token: 'successor' }
    mkdirSync(lock)
    expect((await run(windowsInstallLockStaleProbeCommand(lock, 1200))).lines.at(-1)).toBe('BUSY')
    expect(
      (await runScriptFile(directory, windowsStealInstallLockScript(lock, 1200, owner))).lines.at(
        -1
      )
    ).toBe('BUSY')

    utimesSync(lock, new Date(946_684_800_000), new Date(946_684_800_000))
    expect((await run(windowsInstallLockStaleProbeCommand(lock, 1200))).lines.at(-1)).toBe('STALE')
    expect(
      (await runScriptFile(directory, windowsStealInstallLockScript(lock, 1200, owner))).lines.at(
        -1
      )
    ).toBe('OK')
    expect(readFileSync(join(lock, owner.fileName), 'utf8')).toBe('successor')
  })

  it('releases its own runtime store lock, never the lock of a successor', async () => {
    vi.mocked(execCommand).mockImplementation(async (_conn, command) => {
      const { code, lines } = await run(command)
      if (code !== 0) {
        throw new Error(`exit ${code}`)
      }
      return lines.join('\n')
    })
    const directory = stage()
    const lock = join(directory, '.store-lock')
    const holder = join(lock, '.holder')
    const hold = (task: () => Promise<void>): Promise<void> =>
      withRuntimeStoreLock(
        unusedSshConnection(),
        getRemoteHostPlatform('win32-x64'),
        directory,
        task
      )

    await hold(async () => expect(readFileSync(holder, 'utf8')).toMatch(/^[0-9a-f-]{36}$/))
    expect(existsSync(lock)).toBe(false)

    await hold(async () => writeFileSync(holder, 'successor'))
    expect(readFileSync(holder, 'utf8')).toBe('successor')
  })
})
