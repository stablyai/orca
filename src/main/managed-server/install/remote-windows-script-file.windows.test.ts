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
import { afterEach, describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import { powerShellScriptFileCommand } from '../../ssh/remote-exec/ssh-remote-powershell'
import {
  windowsInstallLockStaleProbeCommand,
  windowsStealInstallLockScript
} from './remote-install-lock-commands'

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
  it('runs the uploaded script at top-level scope with its exit code, then removes it', async () => {
    const result = await runScriptFile(
      stage(),
      [
        '$script:code = 0',
        "function Set-Code { $script:code = 7; Write-Output 'ran' }",
        'Set-Code',
        'exit $script:code'
      ].join('\n')
    )
    expect(result).toEqual({ code: 7, lines: ['ran'] })
  })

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
})
