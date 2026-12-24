import type * as NodePath from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'

// Use Windows path semantics on every host to test UNC and device-namespace watcher rejection.
vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof NodePath>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const subscribeLocalWatcher = vi.fn(async () => {})
const localWatchResultFor = vi.fn(() => 'watching' as const)
const unsubscribeLocalWatcher = vi.fn(() => undefined)

vi.mock('./filesystem-watcher-local-subscription', () => ({
  subscribeLocalWatcher,
  localWatchResultFor,
  unsubscribeLocalWatcher
}))

import { approveUncHostForSession, clearApprovedUncHostsForTest } from '../access/unc-host-approval'
import {
  registerFilesystemWatcherHandlersOn,
  type WatchUncSettingsStore
} from './filesystem-watcher-ipc-registration'

type WatchHandler = (
  event: { sender: { id: number } },
  args: {
    worktreePath: string
    connectionId?: string
    sessionApprovedUncHosts?: readonly string[]
  }
) => Promise<string | undefined>

function registerHarness(
  allowedUncHosts?: readonly string[],
  options?: { trustForwardedSessionUncHosts?: boolean }
): WatchHandler {
  const handlers = new Map<string, WatchHandler>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, listener) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test registrar storing the fs:watchWorktree handler
      handlers.set(channel, listener as unknown as WatchHandler)
    }
  }
  const store: WatchUncSettingsStore = {
    getSettings: () => ({ allowedUncHosts })
  }
  registerFilesystemWatcherHandlersOn(registrar, store, options)
  return handlers.get('fs:watchWorktree')!
}

describe('fs:watchWorktree UNC and device path gate', () => {
  const fakeEvent = { sender: { id: 1 } }

  beforeEach(() => {
    clearApprovedUncHostsForTest()
    subscribeLocalWatcher.mockClear()
    localWatchResultFor.mockClear()
  })

  afterEach(() => {
    clearApprovedUncHostsForTest()
  })

  it('refuses unapproved UNC shares and device-namespace paths without subscribing or statting', async () => {
    const watchWorktree = registerHarness()

    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\fileserver.corp\\team\\docs' })
    ).resolves.toBe('unavailable')
    await expect(
      watchWorktree(fakeEvent, { worktreePath: '//fileserver.corp/team/docs' })
    ).resolves.toBe('unavailable')
    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\?\\UNC\\fileserver.corp\\team\\docs' })
    ).resolves.toBe('unavailable')

    expect(subscribeLocalWatcher).not.toHaveBeenCalled()
  })

  it('allows UNC shares approved for the session or via persisted allowedUncHosts and keeps WSL paths allowed', async () => {
    const watchWorktree = registerHarness(['persisted.corp'])

    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\persisted.corp\\team\\docs' })
    ).resolves.toBe('watching')
    expect(subscribeLocalWatcher).toHaveBeenCalledTimes(1)

    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\session.corp\\team\\docs' })
    ).resolves.toBe('unavailable')
    expect(subscribeLocalWatcher).toHaveBeenCalledTimes(1)

    approveUncHostForSession('session.corp')
    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\session.corp\\team\\docs' })
    ).resolves.toBe('watching')
    expect(subscribeLocalWatcher).toHaveBeenCalledTimes(2)

    await expect(
      watchWorktree(fakeEvent, { worktreePath: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo' })
    ).resolves.toBe('watching')
    expect(subscribeLocalWatcher).toHaveBeenCalledTimes(3)
  })

  it('honors forwarded session UNC approvals only in trusted backend mode and ignores spoofed renderer fields', async () => {
    const directWatch = registerHarness()
    await expect(
      directWatch(fakeEvent, {
        worktreePath: '\\\\spoofed.corp\\team\\docs',
        sessionApprovedUncHosts: ['spoofed.corp']
      })
    ).resolves.toBe('unavailable')
    expect(subscribeLocalWatcher).not.toHaveBeenCalled()

    const backendWatch = registerHarness(undefined, { trustForwardedSessionUncHosts: true })
    await expect(
      backendWatch(fakeEvent, {
        worktreePath: '\\\\forwarded.corp\\team\\docs',
        sessionApprovedUncHosts: ['forwarded.corp']
      })
    ).resolves.toBe('watching')
    expect(subscribeLocalWatcher).toHaveBeenCalledTimes(1)
  })
})
