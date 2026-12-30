import { describe, expect, test } from 'vitest'
import type { DefaultWorktreeHostSettings } from '#shared/execution-host/default-worktree-host'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  forgetRemovedDefaultWorktreeHosts,
  forgetRemovedEnvironmentAsDefaultWorktreeHost
} from './removed-default-worktree-host'

function storeFor(defaultWorktreeHostId: ExecutionHostId | null) {
  const updates: { value: DefaultWorktreeHostSettings; options: unknown }[] = []
  return {
    updates,
    store: {
      getSettings: (): DefaultWorktreeHostSettings => ({ defaultWorktreeHostId }),
      updateSettings: (value: DefaultWorktreeHostSettings, options: { notifyListeners: true }) => {
        updates.push({ value, options })
        return {}
      }
    }
  }
}

describe('forgetRemovedEnvironmentAsDefaultWorktreeHost', () => {
  test('resets a default that names the removed paired server', () => {
    const fake = storeFor(`runtime:${encodeURIComponent('env-1')}`)
    forgetRemovedEnvironmentAsDefaultWorktreeHost(fake.store, 'env-1')
    expect(fake.updates).toEqual([
      { value: { defaultWorktreeHostId: null }, options: { notifyListeners: true } }
    ])
  })

  test('keeps a default that names another server, an SSH target or Automatic', () => {
    const ids: (ExecutionHostId | null)[] = [
      `runtime:${encodeURIComponent('env-2')}`,
      'ssh:box',
      null,
      'local'
    ]
    for (const id of ids) {
      const fake = storeFor(id)
      forgetRemovedEnvironmentAsDefaultWorktreeHost(fake.store, 'env-1')
      expect(fake.updates).toEqual([])
    }
  })
})

describe('forgetRemovedDefaultWorktreeHosts', () => {
  test('resets a runtime default whose server is no longer known', () => {
    const fake = storeFor(`runtime:${encodeURIComponent('gone')}`)
    forgetRemovedDefaultWorktreeHosts(fake.store, new Set(['kept']))
    expect(fake.updates).toEqual([
      { value: { defaultWorktreeHostId: null }, options: { notifyListeners: true } }
    ])
  })

  test('keeps a runtime default whose server is still known', () => {
    const fake = storeFor(`runtime:${encodeURIComponent('kept')}`)
    forgetRemovedDefaultWorktreeHosts(fake.store, new Set(['kept']))
    expect(fake.updates).toEqual([])
  })

  test('keeps a relayed WSL default while its paired machine is known', () => {
    const relayed: ExecutionHostId = `runtime:${encodeURIComponent('relayed-wsl:pc:ubuntu')}`
    const fake = storeFor(relayed)
    forgetRemovedDefaultWorktreeHosts(fake.store, new Set(['pc']))
    expect(fake.updates).toEqual([])
  })

  test('resets a relayed WSL default after its paired machine is removed', () => {
    const relayed: ExecutionHostId = `runtime:${encodeURIComponent('relayed-wsl:pc:ubuntu')}`
    const fake = storeFor(relayed)
    forgetRemovedDefaultWorktreeHosts(fake.store, new Set(['other']))
    expect(fake.updates).toEqual([
      { value: { defaultWorktreeHostId: null }, options: { notifyListeners: true } }
    ])
  })

  test('keeps Local, SSH and Automatic defaults during reconciliation', () => {
    const ids: (ExecutionHostId | null)[] = ['local', 'ssh:box', null]
    for (const id of ids) {
      const fake = storeFor(id)
      forgetRemovedDefaultWorktreeHosts(fake.store, new Set(['kept']))
      expect(fake.updates).toEqual([])
    }
  })
})
