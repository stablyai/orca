import { createHash } from 'node:crypto'
import { openSessionBus } from '../../linux-secret-service/dbus-session-connection'
import {
  dbusArray,
  dbusBuffer,
  dbusString,
  dbusStringArray
} from '../../linux-secret-service/dbus-wire-types'
import { SECRET_SERVICE } from '../../linux-secret-service/secret-service-unlock'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../managed-homes/host-codex-managed-home-ownership'

// Codex's direct keyring backend (codex-rs/login/src/auth/storage.rs, compute_store_key).
// Pin this before login: replacing the staging directory must never redirect cleanup.
export function codexKeyringUser(canonicalHome: string): string {
  const hash = createHash('sha256').update(canonicalHome).digest('hex')
  return `cli|${hash.slice(0, 16)}`
}

const ITEM = 'org.freedesktop.Secret.Item'
const TIMEOUT_MS = 5_000

// Search only the requested Codex slot. Never prompt to unlock on a background account poll.
// A private bus connection owns the Secret Service session and closes it on every exit.
export async function codexKeyringEntry(
  username: string,
  operation: 'read' | 'delete' | { write: string }
): Promise<string | null> {
  const deadline = Date.now() + TIMEOUT_MS
  const bus = await openSessionBus(deadline)
  if (!bus) {
    throw new ManagedCodexHomeTemporarilyUnavailableError('The Linux keyring is unavailable.')
  }
  const timer = setTimeout(() => bus.close(), Math.max(0, deadline - Date.now()))
  try {
    const destination = await bus.resolveOwner(SECRET_SERVICE.destination)
    const service = { ...SECRET_SERVICE, destination }
    const attributes = [
      ['service', 'Codex Auth'],
      ['username', username],
      ['target', 'default']
    ]
    const [unlocked, locked] = await bus.call({
      ...service,
      member: 'SearchItems',
      signature: 'a{ss}',
      body: [attributes]
    })
    const items = dbusStringArray(unlocked)
    if (dbusStringArray(locked).length || items.length > 1) {
      throw new Error('Locked or ambiguous Codex entry.')
    }
    const item = items[0] ? { destination, path: items[0], interface: ITEM } : null
    if (operation === 'delete') {
      if (item) {
        const [prompt] = await bus.call({ ...item, member: 'Delete' })
        if (prompt !== '/') {
          throw new Error('Deleting the Codex entry requires interaction.')
        }
      }
      return null
    }
    const [, session] = await bus.call({
      ...service,
      member: 'OpenSession',
      signature: 'sv',
      body: ['plain', ['s', '']]
    })
    if (operation === 'read') {
      if (!item) {
        return null
      }
      const [secret] = await bus.call({
        ...item,
        member: 'GetSecret',
        signature: 'o',
        body: [session]
      })
      return dbusBuffer(dbusArray(secret)[2]).toString('utf8')
    }

    const secret = [session, Buffer.alloc(0), Buffer.from(operation.write), 'text/plain']
    if (item) {
      // One atomic replacement: never delete an existing login before saving its successor.
      await bus.call({ ...item, member: 'SetSecret', signature: '(oayays)', body: [secret] })
    } else {
      const [collection] = await bus.call({
        ...service,
        member: 'ReadAlias',
        signature: 's',
        body: ['default']
      })
      const [created, prompt] = await bus.call({
        destination,
        path: dbusString(collection),
        interface: 'org.freedesktop.Secret.Collection',
        member: 'CreateItem',
        signature: 'a{sv}(oayays)b',
        body: [
          [
            [`${ITEM}.Label`, ['s', 'Codex Auth']],
            [`${ITEM}.Attributes`, ['a{ss}', [...attributes, ['application', 'rust-keyring']]]]
          ],
          secret,
          false
        ]
      })
      if (prompt !== '/' || dbusString(created) === '/') {
        throw new Error('Could not create an unlocked Codex entry.')
      }
    }
    return null
  } catch {
    // Never surface Secret Service errors or the credential payload to logs or IPC.
    throw new ManagedCodexHomeTemporarilyUnavailableError(
      'Could not access the Codex login in the Linux keyring. Check that the keyring is unlocked.'
    )
  } finally {
    clearTimeout(timer)
    bus.close()
  }
}
