import { runProcess } from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import { createOrcaAdapter } from './orca'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

it('opens no pane when the seat is not on the requested runner', async () => {
  const commands: string[] = []
  vi.mocked(runProcess).mockImplementation(async ({ args = [] }) => {
    commands.push(args.slice(0, 2).join(' '))
    const worktree = {
      worktreeId: 'repo::/work',
      displayName: 'work',
      liveTerminalCount: 0,
      hostId: 'local'
    }
    return {
      code: 0,
      signal: null,
      stdout: JSON.stringify({ ok: true, result: { worktrees: [worktree] } }),
      stderr: '',
      timedOut: false,
      outputTruncated: false
    }
  })

  await expect(
    createOrcaAdapter({ env: {} }).spawn({
      name: 'worker',
      seatId: 'repo::/work',
      host: 'ssh:runner'
    })
  ).rejects.toThrow('is not on ssh:runner')
  expect(commands).toEqual(['worktree ps'])
})
