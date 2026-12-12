import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildObservedSetupCommand } from './observed-setup-command'

describe('buildObservedSetupCommand', () => {
  it('encodes the Windows script as PowerShell expects, with the token in its marker', () => {
    const { command, env } = buildObservedSetupCommand('C:\\r\\setup.cmd', 'windows', 'tok-1')
    const encoded = command.split('-EncodedCommand ')[1]!
    const script = Buffer.from(encoded, 'base64').toString('utf16le')
    expect(script).toContain('__ORCA_SETUP_COMPLETE__:tok-1:')
    expect(script).toContain('exit $status')
    expect(env?.ORCA_SETUP_RUNNER_PATH).toBeTypeOf('string')
  })

  it.skipIf(process.platform === 'win32').each([0, 3])(
    'a POSIX setup that exits %i prints that status under the token',
    (status) => {
      const dir = mkdtempSync(join(tmpdir(), 'observed-setup-'))
      try {
        const runner = join(dir, 'setup.sh')
        writeFileSync(runner, `#!/bin/bash\necho installing\nexit ${status}\n`, { mode: 0o755 })
        const { command } = buildObservedSetupCommand(runner, 'posix', 'tok-1')
        let output = ''
        try {
          output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
        } catch (error) {
          output = error instanceof Error && 'stdout' in error ? String(error.stdout) : ''
        }
        expect(output).toContain(`\n__ORCA_SETUP_COMPLETE__:tok-1:${status}\n`)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})
