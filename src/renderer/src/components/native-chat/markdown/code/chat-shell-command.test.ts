import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { chatShellCommand } from './chat-shell-command'

it('passes a WSL working directory in the guest shell path space', () => {
  const source = String.raw`\\wsl.localhost\Ubuntu\home\demo project`
  const plan = chatShellCommand('sh', 'pwd', source)
  expect(plan?.env.ORCA_CHAT_CWD).toBe('/home/demo project')
})

it('does not execute a shell block in the fallback directory if its chat directory is gone', async () => {
  const windows = process.platform === 'win32'
  const cwd = join(tmpdir(), randomUUID())
  const text = windows ? "Write-Output ('ORCA-' + 'RAN')" : "printf '%s%s\\n' ORCA- RAN"
  const plan = chatShellCommand(windows ? 'powershell' : 'sh', text, cwd)!
  const result = await runProcess({
    program: windows ? 'powershell.exe' : '/bin/sh',
    args: windows
      ? ['-NoProfile', '-NonInteractive', '-Command', plan.command]
      : ['-c', plan.command],
    cwd: tmpdir(),
    env: { ...process.env, ...plan.env, SHELL: '/bin/sh' },
    timeoutMs: 10_000
  })
  expect(result.timedOut).toBe(false)
  expect(result.stderr).toContain(cwd)
  expect(result.stdout).not.toContain('ORCA-RAN')
})
