import { devices, invite, invites, revoke, revokeInvite } from './enrollment.js'
import { stop } from './mailbox.js'
import { check, Fault, id } from './protocol.js'
import { dataFile, Store } from './store.js'

function command(s: Store, [action, ...args]: string[]) {
  const target = () => {
    check(args.length === 1)
    return id(args[0])
  }
  switch (action) {
    case 'init':
      return { spaceId: s.spaceId, instanceId: s.instanceId }
    case 'invite':
      return invite(s, args.length ? args : ['publish'])
    case 'invites':
      return invites(s)
    case 'revoke-invite':
      revokeInvite(s, target())
      return { revoked: true }
    case 'devices':
      return devices(s)
    case 'revoke':
      revoke(s, target())
      return { revoked: true }
    case 'stop-chain':
      return s.transaction(() => stop(s, target(), null))
    default:
      throw new Fault(400, 'unknown_command')
  }
}

try {
  const s = new Store(dataFile())
  try {
    process.stdout.write(JSON.stringify(command(s, process.argv.slice(2))) + '\n')
  } finally {
    s.db.close()
  }
} catch (error) {
  console.error(error instanceof Fault ? error.message : 'Mailbox administration failed')
  process.exitCode = 1
}
