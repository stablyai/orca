import { expect, it } from 'vitest'
import { SshConnectionManager } from '../ssh/connection/ssh-connection-manager'
import {
  clearSshUserDisconnected,
  isSshUserDisconnected,
  recordSshUserDisconnected
} from '../ssh/connection/ssh-user-disconnect'
import { publishBackendSshHolds, restoreBackendSshHolds } from './backend-ssh-holds'

it('refuses a background dial after the backend that handled Disconnect dies', async () => {
  const target = { id: 'box', label: 'Box', host: 'example.invalid', port: 22, username: 'fixture' }
  const owner = new AbortController()
  let retained: unknown
  publishBackendSshHolds((value) => {
    retained = structuredClone(value)
  }, owner.signal)
  recordSshUserDisconnected(target.id)
  owner.abort()
  clearSshUserDisconnected(target.id)

  restoreBackendSshHolds(retained)
  try {
    expect(isSshUserDisconnected(target.id)).toBe(true)
    const replacement = new SshConnectionManager({ onStateChange() {} })
    await expect(replacement.connect(target)).rejects.toMatchObject({
      code: 'ssh_user_disconnected'
    })
  } finally {
    clearSshUserDisconnected(target.id)
  }
})
