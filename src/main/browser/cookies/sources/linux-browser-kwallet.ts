import {
  DBUS_DAEMON,
  DbusError,
  type DbusSessionConnection
} from '../../../linux-secret-service/dbus-session-connection'
import { dbusBuffer, dbusNumber, dbusString } from '../../../linux-secret-service/dbus-wire-types'
import { addPortalSecret, type Lookup } from './linux-browser-secret-lookup'

const KWALLET_SERVICES = [
  { destination: 'org.kde.kwalletd6', path: '/modules/kwalletd6' },
  { destination: 'org.kde.kwalletd5', path: '/modules/kwalletd5' }
]
const KWALLET_APP_ID = 'Orca'
const KWALLET_PORTAL_FOLDER = 'xdg-desktop-portal'

async function nameOwner(connection: DbusSessionConnection, name: string): Promise<string | null> {
  return connection
    .call({ ...DBUS_DAEMON, member: 'GetNameOwner', signature: 's', body: [name] })
    .then(
      ([owner]) => (typeof owner === 'string' ? owner : null),
      () => null
    )
}

/** Whether the user already dismissed a KWallet Secret Service unlock prompt (ksecretd or kwalletd). */
async function dismissedByThisWallet(
  connection: DbusSessionConnection,
  dismissedOwner: string | null,
  walletOwner: string
): Promise<boolean> {
  if (!dismissedOwner) {
    return false
  }
  if (dismissedOwner === walletOwner) {
    return true
  }
  for (const name of [...KWALLET_SERVICES.map((s) => s.destination), 'org.kde.ksecretd']) {
    if ((await nameOwner(connection, name)) === dismissedOwner) {
      return true
    }
  }
  return false
}

type WalletCall = (
  member: string,
  signature: string,
  body: unknown[],
  timeoutMs?: number
) => Promise<unknown>

/** Which wanted entries the network wallet holds, without opening it; null if there is nothing to open for. */
async function probeWallet(
  call: WalletCall,
  query: Lookup['query'],
  havePassword: boolean,
  wantPortal: boolean
): Promise<{ wallet: string; wantPassword: boolean; portalAppIds: string[] } | null> {
  if (!(await call('isEnabled', '', []).catch(() => false))) {
    return null
  }
  const wallet = dbusString(await call('networkWallet', '', []))
  // keyDoesNotExist reads the wallet's unencrypted index, so it never prompts.
  const exists = async (folder: string, key: string) =>
    (await call('keyDoesNotExist', 'sss', [wallet, folder, key])) === false
  const entry = query.kwalletEntry
  const wantPassword = !havePassword && !!entry && (await exists(entry.folder, entry.service))
  const portalAppIds: string[] = []
  if (wantPortal) {
    for (const appId of query.portalAppIds) {
      if (await exists(KWALLET_PORTAL_FOLDER, appId)) {
        portalAppIds.push(appId)
      }
    }
  }
  // Open (which can show the unlock dialog) only for entries the wallet really has.
  return wantPassword || portalAppIds.length > 0 ? { wallet, wantPassword, portalAppIds } : null
}

export async function readKWallet(
  { connection, query, secrets, deadline, dismissedPromptOwner }: Lookup,
  kdeSession: boolean
): Promise<void> {
  for (const service of KWALLET_SERVICES) {
    // Outside KDE, resolveOwner with noAutoStart checks ownership without ever activating kwalletd.
    const owner = await connection
      .resolveOwner(service.destination, {
        noAutoStart: !kdeSession,
        timeoutMs: Math.min(5_000, Math.max(1, deadline - Date.now()))
      })
      .catch(() => null)
    if (!owner) {
      continue
    }
    const call: WalletCall = async (member, signature, body, timeoutMs) =>
      (
        await connection.call({
          destination: owner,
          path: service.path,
          interface: 'org.kde.KWallet',
          member,
          signature,
          body,
          timeoutMs: timeoutMs ?? Math.min(5_000, Math.max(1, deadline - Date.now())),
          noAutoStart: !kdeSession
        })
      )[0]
    // A probe that fails (for example kwalletd exiting mid-lookup) moves on to the next service.
    const probe = await probeWallet(
      call,
      query,
      secrets.password !== null,
      kdeSession && secrets.portalSecrets.length === 0
    ).catch(() => null)
    if (!probe) {
      continue
    }
    const { wallet, wantPassword, portalAppIds } = probe
    const markLocked = (): void => {
      if (wantPassword) {
        secrets.failure = 'keyring-locked'
      }
      if (portalAppIds.length > 0) {
        secrets.portalFailure = 'keyring-locked'
      }
    }
    const entry = query.kwalletEntry
    // The user already dismissed this wallet's unlock prompt through the Secret Service.
    if (await dismissedByThisWallet(connection, dismissedPromptOwner, owner)) {
      markLocked()
      return
    }
    const openTimeoutMs = deadline - Date.now() - 50
    if (openTimeoutMs <= 0) {
      return
    }
    let handle: number
    try {
      handle = dbusNumber(await call('open', 'sxs', [wallet, 0n, KWALLET_APP_ID], openTimeoutMs))
    } catch (error) {
      // Only an unanswered dialog (local open timeout or budget expiry) means locked; peer exits move on.
      const timedOut =
        Date.now() >= deadline - 50 ||
        (error instanceof DbusError &&
          error.errorName === 'org.freedesktop.DBus.Error.NoReply' &&
          error.message === 'open timed out')
      if (timedOut) {
        markLocked()
        return
      }
      continue
    }
    if (handle < 0) {
      markLocked()
      return
    }
    try {
      if (wantPassword && entry) {
        const password = await call('readPassword', 'isss', [
          handle,
          entry.folder,
          entry.service,
          KWALLET_APP_ID
        ])
          .then(dbusString)
          .catch(() => '')
        if (password) {
          secrets.password = Buffer.from(password, 'utf8')
        }
      }
      for (const appId of portalAppIds) {
        // KWallet's portal backend keeps each app's secret under this folder, keyed by app id.
        const value = await call('readEntry', 'isss', [
          handle,
          KWALLET_PORTAL_FOLDER,
          appId,
          KWALLET_APP_ID
        ])
          .then(dbusBuffer)
          .catch(() => null)
        if (value) {
          addPortalSecret(secrets, value)
        }
      }
    } finally {
      await call('close', 'ibs', [handle, false, KWALLET_APP_ID]).catch(() => {})
    }
    // kwalletd6 and kwalletd5 back the same wallet files; stop once a daemon opened to avoid activating kwalletd5 or double-prompting.
    return
  }
}
