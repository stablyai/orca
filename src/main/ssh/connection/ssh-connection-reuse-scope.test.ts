import { expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { SshConnectionManager } from './ssh-connection-manager'
import { runOverLiveSshConnection } from './ssh-connection-reuse-scope'

const opened = vi.hoisted(() => {
  const connections: { status: string; disconnect: ReturnType<typeof vi.fn> }[] = []
  return connections
})

vi.mock('./ssh-connection', () => ({
  SshConnection: class {
    status = 'connected'
    disconnect = vi.fn(async () => {})
    constructor() {
      opened.push(this)
    }
    getState() {
      return { status: this.status }
    }
    async connect() {}
    isAwaitingCredential() {
      return false
    }
    getReusableCredentials() {
      return undefined
    }
    setCallbacks() {}
  }
}))

const target: SshTarget = { id: 'box', label: 'box', host: 'box', port: 22, username: 'me' }

it('fails a connect inside the scope instead of replacing a connection SSH is reconnecting', async () => {
  const manager = new SshConnectionManager({ onStateChange: () => {} })
  const live = await manager.connect(target)
  await expect(runOverLiveSshConnection('box', live, () => manager.connect(target))).resolves.toBe(
    live
  )

  opened[0].status = 'reconnecting'
  await expect(
    runOverLiveSshConnection('box', live, () => manager.connect(target))
  ).rejects.toThrow('no longer live')
  expect(opened[0].disconnect).not.toHaveBeenCalled()
  expect(manager.getConnection('box')).toBe(live)

  // Outside the scope, a connect replaces it as before.
  expect(await manager.connect(target)).not.toBe(live)
  expect(opened[0].disconnect).toHaveBeenCalled()
})
