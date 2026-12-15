import { expect, it } from 'vitest'
import { mobileTaskFilePath } from './mobile-task-file-path'

it('shares a file root across concurrent tabs and revisits only within the same connection', async () => {
  let calls = 0
  let connectedAt = 1
  const client = {
    getLastConnectedAt: () => connectedAt,
    sendRequest: async () => {
      calls++
      return {
        id: 'lookup',
        ok: true as const,
        result: { worktree: { path: '/task/app' }, mobileFileRoot: '/task' }
      }
    }
  }
  const read = () => mobileTaskFilePath(client, 'app::/task/app', 'index.ts')
  expect(
    await Promise.all([
      read(),
      mobileTaskFilePath(client, 'app::/task/app', 'index.ts', '/task/lib/index.ts')
    ])
  ).toEqual(['app/index.ts', 'lib/index.ts'])
  await read()
  expect(calls).toBe(1)
  connectedAt++
  await read()
  expect(calls).toBe(2)
})
