import { expect, it } from 'vitest'
import { mobileTaskFilePath } from './mobile-task-file-path'

// #68229 added a serial worktree.show request to every phone file-tab read.
it('shares a file root across concurrent tabs and revisits only within the same connection', async () => {
  let calls = 0
  let connectedAt = 1
  let connected = true
  const client = {
    getLastConnectedAt: () => connectedAt,
    getState: (): 'connected' | 'reconnecting' => (connected ? 'connected' : 'reconnecting'),
    sendRequest: async () => {
      calls++
      return {
        id: 'lookup',
        ok: true as const,
        result: {
          worktree: { path: '/task/app' },
          mobileFileRoot: calls === 1 ? '/task' : undefined
        }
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
  connected = false
  expect(await read()).toBe('index.ts')
  connectedAt++
  connected = true
  expect(await read()).toBe('index.ts')
  await read()
  expect(calls).toBe(3)
})
