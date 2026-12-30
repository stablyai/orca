import { expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'
import type * as DistroCatalog from '../../../wsl/discovery/distro-catalog'

const wsl = vi.hoisted((): { listed: string[]; starts: string[][] } => ({ listed: [], starts: [] }))

vi.mock('../../../wsl/discovery/distro-catalog', async (importOriginal) => {
  const { resolveRunningWslDistros } =
    await import('../../../wsl/discovery/wsl-running-distro-cache')
  return {
    ...(await importOriginal<typeof DistroCatalog>()),
    listRunningWslDistrosAsync: (
      options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
    ) => resolveRunningWslDistros(async () => [...wsl.listed], options)
  }
})
// The user stops the distro while its login PATH is read.
vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  runProcess: async ({ args }: { args: string[] }) => {
    wsl.starts.push(args)
    wsl.listed = []
    return { code: 0, stdout: '', stderr: '', timedOut: false }
  }
}))

import { parseGuestWorktrees, readGuestWorktrees } from './wsl-move-guest-worktrees'

it('reads no worktrees from an answer that was cut off, so none counts as gone', () => {
  const answer = 'mount C /mnt/c\nhere /home/me/app\nmissing /mnt/c/trees/wt\nend\n'

  expect(parseGuestWorktrees(answer)?.worktrees).toEqual([
    { path: '/home/me/app', exists: true },
    { path: '/mnt/c/trees/wt', exists: false }
  ])
  expect(parseGuestWorktrees(answer.replace('end\n', ''))).toBeNull()
  expect(parseGuestWorktrees('mount C /mnt/c\nhere /home/me/a')).toBeNull()
})

it('runs no Git in a distro that stopped while its login PATH was read', async () => {
  wsl.listed = ['Ubuntu']
  expect(await readGuestWorktrees('Ubuntu', '/home/me/app', [])).toBeNull()
  expect(wsl.starts).toHaveLength(1)
  expect(wsl.starts[0].join(' ')).not.toContain('worktree list')
})
