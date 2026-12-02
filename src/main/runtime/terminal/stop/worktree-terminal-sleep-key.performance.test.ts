import { expect, it, vi } from 'vitest'
import { getConnectionExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hostSleepKey, WorktreeTerminalSleepStates } from './worktree-terminal-sleep-key'

// #54973: host-blind receipt lookups must not enumerate sleeping workspaces.
it.each([150, 1_500])('looks up a sleeping workspace among %i host-scoped records', (count) => {
  const sleeps = new WorktreeTerminalSleepStates<string>()
  const local = getConnectionExecutionHostId(null)
  const ssh = getConnectionExecutionHostId('remote')
  const folder = 'repo::/home/bot::workspace:11111111-1111-4111-a111-111111111111'
  const sibling = 'repo::/home/bot::workspace:22222222-2222-4222-a222-222222222222'
  const localKey = hostSleepKey(local, folder)
  const remoteKey = hostSleepKey(ssh, folder)
  for (let index = 0; index < count; index++) {
    sleeps.set(hostSleepKey(local, `repo::/checkout/${index}`), 'sleeping')
  }
  const keys = vi.spyOn(sleeps, 'keys')
  expect(sleeps.hasWorkspace(folder)).toBe(false)
  sleeps.set(localKey, 'pending')
  expect(sleeps.hasWorkspace(folder)).toBe(true)
  expect(sleeps.hasWorkspace(sibling)).toBe(false)
  sleeps.set(localKey, 'sleeping')
  sleeps.set(remoteKey, 'sleeping')
  expect(sleeps.delete(localKey)).toBe(true)
  expect(sleeps.delete(localKey)).toBe(false)
  expect(sleeps.hasWorkspace(folder)).toBe(true)
  expect(sleeps.delete(remoteKey)).toBe(true)
  expect(sleeps.hasWorkspace(folder)).toBe(false)
  expect(keys).not.toHaveBeenCalled()
})
