import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { quotePowerShellLiteral } from '../../../../../shared/shell/launch/powershell-native-argument'
import { posixVerificationCommand, windowsVerificationCommand } from './ssh-verification-command'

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
  'preserves a Windows SSH verifier native exit code and stderr',
  async () => {
    const script = `& ${quotePowerShellLiteral(process.execPath)} -e "process.stderr.write('check failed'); process.exit(7)"`
    const [program, ...args] = windowsVerificationCommand(tmpdir(), script, 5_000).split(' ')
    const result = await runProcess({ program, args, timeoutMs: 15_000 })
    expect(result.code).toBe(7)
    expect(result.stderr).toContain('check failed')
  }
)
