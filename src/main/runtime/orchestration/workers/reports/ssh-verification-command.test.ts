import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { quotePowerShellLiteral } from '#shared/shell/launch/powershell-native-argument'
import { powerShellScriptFileCommand } from '../../../../ssh/remote-exec/ssh-remote-powershell'
import { posixVerificationCommand, windowsVerificationScript } from './ssh-verification-command'

it.skipIf(process.platform === 'win32')(
  'stops a timed-out SSH verifier and its background child',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-verify-ssh-'))
    try {
      const command = 'sleep 60 & printf "child=%s\n" "$!"; wait'
      const result = await runProcess({
        program: 'bash',
        args: ['-c', posixVerificationCommand(cwd, command, 1_000, 4_096)],
        timeoutMs: 5_000,
        detached: true
      })
      expect(result.code).toBe(137)
      const pid = result.stdout.match(/child=(\d+)/)?.[1]
      expect(pid).toBeDefined()
      const processState = await runProcess({
        program: 'ps',
        args: ['-o', 'stat=', '-p', pid!]
      })
      expect(processState.stdout.trim()).toMatch(/^(?:Z.*)?$/)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform !== 'win32')(
  'stops the Windows SSH verifier job after its root exits and preserves the exit code',
  async () => {
    const worker = `
      const { spawn } = require('node:child_process')
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], {
        stdio: ['ignore', 'inherit', 'inherit'],
        windowsHide: true
      })
      child.unref()
      process.stdout.write('pid=' + child.pid + '\\n')
      process.stderr.write('check failed\\n')
      process.exitCode = 7
    `
    const script = `& ${quotePowerShellLiteral(process.execPath)} -e ${quotePowerShellLiteral(worker)}`
    const cleanup = '__test_verified_cleanup__'
    const cwd = await mkdtemp(join(tmpdir(), 'orca-verify-ssh-'))
    try {
      const scriptPath = join(cwd, 'verify.txt')
      await writeFile(scriptPath, windowsVerificationScript(cwd, script, 8_000, cleanup))
      const [program, ...args] = powerShellScriptFileCommand(scriptPath).split(' ')
      const result = await runProcess({ program, args, timeoutMs: 25_000 })
      const pid = result.stdout.match(/pid=(\d+)/)?.[1]
      expect(pid).toBeDefined()
      expect(result.code).toBe(7)
      expect(result.stderr).toContain('check failed')
      expect(result.stderr).toContain(cleanup)
      expect(() => process.kill(Number(pid), 0)).toThrow()
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  }
)
