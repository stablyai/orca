import { createHash } from 'node:crypto'
import { DbusError, openSessionBus } from '../../linux-secret-service/dbus-session-connection'
import * as wire from '../../linux-secret-service/dbus-wire-types'
import { SECRET_SERVICE } from '../../linux-secret-service/secret-service-unlock'
import { ManagedCodexHomeTemporarilyUnavailableError as Unavailable } from '../managed-homes/host-codex-managed-home-ownership'

export class NoSecretService extends Unavailable {}

// Codex's compute_store_key hashes the canonical CODEX_HOME, including for staging.
export function codexKeyringUser(canonicalHome: string): string {
  return `cli|${createHash('sha256').update(canonicalHome).digest('hex').slice(0, 16)}`
}

const ITEM = 'org.freedesktop.Secret.Item'
const COLLECTION = 'org.freedesktop.Secret.Collection'
const PROPERTIES = 'org.freedesktop.DBus.Properties'

export async function codexKeyringEntry(
  home: string,
  operation: 'read' | 'delete' | 'check' | { write: string }
): Promise<string | null> {
  const deadline = Date.now() + 5000
  const bus = await openSessionBus(deadline, process.env, true).catch(() => {
    throw new Unavailable('Cannot connect to the Linux keyring.')
  })
  if (!bus) {
    throw new NoSecretService('Linux Secret Service is unavailable.')
  }
  const timer = setTimeout(() => bus.close(), Math.max(0, deadline - Date.now()))
  let connected = false
  try {
    const owner = await bus.resolveOwner(SECRET_SERVICE.destination)
    connected = true
    const call = (
      path: string,
      iface: string,
      member: string,
      signature = '',
      ...body: unknown[]
    ) => bus.call({ destination: owner, path, interface: iface, member, signature, body })
    const service = call.bind(null, SECRET_SERVICE.path, SECRET_SERVICE.interface)
    const attributes = [
      ['service', 'Codex Auth'],
      ['username', codexKeyringUser(home)],
      ['target', 'default']
    ]
    const [unlocked, locked] = await service('SearchItems', 'a{ss}', attributes)
    const items = wire.dbusStringArray(unlocked)
    const [alias] = await service('ReadAlias', 's', 'default')
    const path = wire.dbusString(alias)
    const collection = call.bind(null, path, COLLECTION)
    const blocked =
      path === '/'
        ? items.length > 0 || typeof operation === 'object'
        : (await call(path, PROPERTIES, 'Get', 'ss', COLLECTION, 'Locked'))[0] !== false
    if (blocked || wire.dbusStringArray(locked).length || items.length > 1) {
      throw new Error('Locked or ambiguous Codex entry.')
    }
    const item = items[0]
    if (operation === 'check' || (!item && typeof operation === 'string')) {
      return null
    }
    if (operation === 'delete') {
      const [prompt] = await call(item, ITEM, 'Delete')
      if (prompt !== '/') {
        throw new Error('Interactive delete refused.')
      }
      return null
    }
    const [, session] = await service('OpenSession', 'sv', 'plain', ['s', ''])
    if (operation === 'read') {
      const [secret] = await call(item, ITEM, 'GetSecret', 'o', session)
      return wire.dbusBuffer(wire.dbusArray(secret)[2]).toString('utf8')
    }
    const secret = [session, Buffer.alloc(0), Buffer.from(operation.write), 'text/plain']
    if (item) {
      await call(item, ITEM, 'SetSecret', '(oayays)', secret)
    } else {
      const props = [
        [`${ITEM}.Label`, ['s', 'Codex Auth']],
        [`${ITEM}.Attributes`, ['a{ss}', [...attributes, ['application', 'rust-keyring']]]]
      ]
      const result = await collection('CreateItem', 'a{sv}(oayays)b', props, secret, false)
      if (result[1] !== '/' || wire.dbusString(result[0]) === '/') {
        throw new Error('Could not create entry.')
      }
    }
    return null
  } catch (error) {
    if (
      !connected &&
      error instanceof DbusError &&
      error.errorName === 'org.freedesktop.DBus.Error.ServiceUnknown'
    ) {
      throw new NoSecretService('Linux Secret Service is unavailable.')
    }
    // Never propagate D-Bus messages or credential payloads to logs or IPC.
    throw new Unavailable('Unlock the Linux keyring or set up a default keyring and retry.')
  } finally {
    clearTimeout(timer)
    bus.close()
  }
}
