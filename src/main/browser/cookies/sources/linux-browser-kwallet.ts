import type { DbusSessionConnection } from '../../../linux-secret-service/dbus-session-connection'
import { SECRET_SERVICE } from '../../../linux-secret-service/secret-service-unlock'
import { dbusBuffer, dbusNumber, dbusString } from '../../../linux-secret-service/dbus-wire-types'
import { addPortalSecret, type Lookup } from './linux-browser-secret-lookup'

const KWALLET_SERVICES = [
  { destination: 'org.kde.kwalletd6', path: '/modules/kwalletd6' },
  { destination: 'org.kde.kwalletd5', path: '/modules/kwalletd5' }
]
const KWALLET_APP_ID = 'Orca'
const KWALLET_PORTAL_FOLDER = 'xdg-desktop-portal'
async function nameHasOwner(connection: DbusSessionConnection, name: string): Promise<boolean> {
  const [owned] = await connection.call({
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'NameHasOwner',
    signature: 's',
    body: [name]
  })
  return owned === true
}

async function nameOwner(connection: DbusSessionConnection, name: string): Promise<string | null> {
  return connection
    .call({
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'GetNameOwner',
      signature: 's',
      body: [name]
    })
    .then(
      ([owner]) => (typeof owner === 'string' ? owner : null),
      () => null
    )
}

/** Whether the Secret Service is KWallet itself (ksecretd), so its unlock prompt was the wallet's. */
async function secretServiceIsKWallet(
  connection: DbusSessionConnection,
  kwalletName: string
): Promise<boolean> {
  const secretsOwner = await nameOwner(connection, SECRET_SERVICE.destination)
  if (!secretsOwner) {
    return false
  }
  for (const name of [kwalletName, 'org.kde.ksecretd']) {
    if ((await nameOwner(connection, name)) === secretsOwner) {
      return true
    }
  }
  return false
}

export async function readKWallet(
  { connection, query, secrets, deadline, promptDismissed }: Lookup,
  kdeSession: boolean
): Promise<void> {
  for (const service of KWALLET_SERVICES) {
    // Outside KDE, never D-Bus-activate kwalletd.
    if (!kdeSession && !(await nameHasOwner(connection, service.destination))) {
      continue
    }
    const call = async (member: string, signature: string, body: unknown[], timeoutMs?: number) =>
      (
        await connection.call({
          ...service,
          interface: 'org.kde.KWallet',
          member,
          signature,
          body,
          timeoutMs,
          // Outside KDE, a kwalletd that exits between calls must not be restarted.
          noAutoStart: !kdeSession
        })
      )[0]
    if (!(await call('isEnabled', '', []).catch(() => false))) {
      continue
    }
    const wallet = dbusString(await call('networkWallet', '', []))
    // keyDoesNotExist reads the wallet's unencrypted index, so it never prompts.
    const exists = async (folder: string, key: string) =>
      (await call('keyDoesNotExist', 'sss', [wallet, folder, key])) === false
    const entry = query.kwalletEntry
    const wantPassword = !secrets.password && entry && (await exists(entry.folder, entry.service))
    const portalAppIds: string[] = []
    if (kdeSession) {
      for (const appId of query.portalAppIds) {
        if (await exists(KWALLET_PORTAL_FOLDER, appId)) {
          portalAppIds.push(appId)
        }
      }
    }
    // Open (which can show the unlock dialog) only for entries the wallet really has.
    if (!wantPassword && portalAppIds.length === 0) {
      continue
    }
    // The user already dismissed this wallet's unlock prompt through the Secret Service.
    if (promptDismissed && (await secretServiceIsKWallet(connection, service.destination))) {
      return
    }
    const handle = dbusNumber(
      await call('open', 'sxs', [wallet, 0n, KWALLET_APP_ID], Math.max(1, deadline - Date.now()))
    )
    if (handle < 0) {
      if (wantPassword) {
        secrets.failure = 'keyring-locked'
      }
      if (portalAppIds.length > 0) {
        secrets.portalFailure = 'keyring-locked'
      }
      return
    }
    try {
      if (wantPassword && entry) {
        const password = dbusString(
          await call('readPassword', 'isss', [handle, entry.folder, entry.service, KWALLET_APP_ID])
        )
        if (password) {
          secrets.password = Buffer.from(password, 'utf8')
        }
      }
      for (const appId of portalAppIds) {
        // KWallet's portal backend keeps each app's secret under this folder, keyed by app id.
        addPortalSecret(
          secrets,
          dbusBuffer(
            await call('readEntry', 'isss', [handle, KWALLET_PORTAL_FOLDER, appId, KWALLET_APP_ID])
          )
        )
      }
    } finally {
      await call('close', 'ibs', [handle, false, KWALLET_APP_ID]).catch(() => {})
    }
    return
  }
}
