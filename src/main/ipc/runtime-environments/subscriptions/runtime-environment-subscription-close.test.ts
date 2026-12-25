import { expect, it, vi } from 'vitest'
import { closeStreamsLeftBehind } from './runtime-environment-subscription-close'
import type { PendingRuntimeSubscription } from './runtime-environment-subscription-setup'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))

it('reopens only streams the control connection does not carry to the new address', () => {
  const kept = new Map<string, PendingRuntimeSubscription>()
  const closed: string[] = []
  const keep = (name: string, method: string, ownSocket?: true): void =>
    void kept.set(name, {
      ownerWebContentsId: 1,
      environmentId: 'server',
      method,
      ownSocket,
      close: () => {},
      notifyClosed: () => closed.push(name)
    })
  keep('terminals', 'terminal.multiplex')
  keep('watch', 'files.watch')
  keep('watch on an old server', 'files.watch', true)
  keep('browser', 'browser.screencast')

  closeStreamsLeftBehind([kept], 'server', 'terminals')
  expect(closed).toEqual(['terminals'])
  closeStreamsLeftBehind([kept], 'server', 'all')
  expect(closed).toEqual(['terminals', 'watch on an old server', 'browser'])
})
