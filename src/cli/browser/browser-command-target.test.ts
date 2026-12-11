import { describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getBrowserCommandTarget } from './browser-command-target'

function unusedClient(): RuntimeClient {
  const client = new RuntimeClient('/tmp/orca-unused-user-data', 60_000, null, null)
  vi.spyOn(client, 'call').mockRejectedValue(
    new Error('a refused selector must not reach the client')
  )
  return client
}

const missingValue = (name: string) => ({
  code: 'invalid_argument',
  message: `Missing value for --${name}`
})

describe('empty browser target selectors', () => {
  it('refuses an explicitly empty --worktree instead of resolving the caller worktree', async () => {
    await expect(
      getBrowserWorktreeSelector(new Map([['worktree', '']]), '/tmp', unusedClient())
    ).rejects.toMatchObject(missingValue('worktree'))
  })

  it('refuses an explicitly empty --page', async () => {
    await expect(
      getBrowserCommandTarget(new Map([['page', '']]), '/tmp', unusedClient())
    ).rejects.toMatchObject(missingValue('page'))
  })

  it('reports the empty --page before checking --expect-url support', async () => {
    await expect(
      getBrowserCommandTarget(
        new Map([
          ['page', ''],
          ['expect-url', 'https://example.com']
        ]),
        '/tmp',
        unusedClient()
      )
    ).rejects.toMatchObject(missingValue('page'))
  })

  it('refuses an explicitly empty --worktree next to --page', async () => {
    await expect(
      getBrowserCommandTarget(
        new Map([
          ['page', 'page-1'],
          ['worktree', '']
        ]),
        '/tmp',
        unusedClient()
      )
    ).rejects.toMatchObject(missingValue('worktree'))
  })
})
