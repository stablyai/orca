import {
  DbusSessionConnection,
  sessionBusSocketPath
} from '../../../linux-secret-service/dbus-session-connection'
import {
  SECRET_SERVICE,
  unlockSecretItems
} from '../../../linux-secret-service/secret-service-unlock'
import {
  dbusArray,
  dbusBuffer,
  dbusNumber,
  dbusString,
  dbusStringArray
} from '../../../linux-secret-service/dbus-wire-types'
import type { LinuxCookieKeyFailure } from '../../../../shared/browser/workspaces/browser-workspace-types'

export type LinuxBrowserSecretQuery = {
  keychainService: string
  keychainAccount: string
  applications: readonly string[]
  kwalletEntry?: { service: string; folder: string }
  // XDG desktop portal app ids whose secret may key the browser's v12 values.
  portalAppIds: readonly string[]
}

export type LinuxBrowserSecrets = {
  password: Buffer | null
  portalSecrets: Buffer[]
  // Why the password, or every portal secret, could not be read.
  failure?: LinuxCookieKeyFailure
  portalFailure?: LinuxCookieKeyFailure
}

const KWALLET_SERVICES = [
  { destination: 'org.kde.kwalletd6', path: '/modules/kwalletd6' },
  { destination: 'org.kde.kwalletd5', path: '/modules/kwalletd5' }
]
const KWALLET_APP_ID = 'Orca'
const KWALLET_PORTAL_FOLDER = 'xdg-desktop-portal'
const CALL_TIMEOUT_MS = 5_000
// Unlock prompts and wallet dialogs wait for the user; the whole lookup stays inside remote imports' 30 s budget.
const LOOKUP_BUDGET_MS = 25_000

export function isKdeDesktopSession(): boolean {
  const desktop = `${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.DESKTOP_SESSION ?? ''}`
  return process.env.KDE_FULL_SESSION === 'true' || /\bkde\b|\bplasma\b/i.test(desktop)
}

type Lookup = {
  connection: DbusSessionConnection
  query: LinuxBrowserSecretQuery
  secrets: LinuxBrowserSecrets
  deadline: number
  // Set once the user dismisses an unlock prompt, so the Secret Service doesn't ask again.
  promptDismissed: boolean
}

/** Reads the browser's Safe Storage password and portal secrets over D-Bus, with no helper tools installed. */
export async function readLinuxBrowserSecrets(
  query: LinuxBrowserSecretQuery
): Promise<LinuxBrowserSecrets> {
  const deadline = Date.now() + LOOKUP_BUDGET_MS
  const unavailable: LinuxBrowserSecrets = {
    password: null,
    portalSecrets: [],
    failure: 'key-unavailable',
    portalFailure: 'key-unavailable'
  }
  const socketPath = await sessionBusSocketPath()
  if (!socketPath) {
    return unavailable
  }
  let connection: DbusSessionConnection
  try {
    connection = await DbusSessionConnection.open(
      socketPath,
      Math.min(CALL_TIMEOUT_MS, LOOKUP_BUDGET_MS)
    )
  } catch {
    return unavailable
  }
  const secrets: LinuxBrowserSecrets = { password: null, portalSecrets: [] }
  // Closing rejects every pending call, so an unanswered dialog can't outlast the budget.
  const budgetTimer = setTimeout(() => connection.close(), Math.max(0, deadline - Date.now()))
  try {
    const lookup: Lookup = { connection, query, secrets, deadline, promptDismissed: false }
    // One backend failing must not hide the other.
    await readSecretService(lookup).catch(() => {})
    const kde = isKdeDesktopSession()
    // KWallet's portal backend serves KDE sessions only.
    if (!secrets.password || (kde && secrets.portalSecrets.length === 0)) {
      await readKWallet(lookup, kde).catch(() => {})
    }
  } finally {
    clearTimeout(budgetTimer)
    connection.close()
  }
  secrets.failure = secrets.password ? undefined : (secrets.failure ?? 'key-unavailable')
  secrets.portalFailure =
    secrets.portalSecrets.length > 0 ? undefined : (secrets.portalFailure ?? 'key-unavailable')
  return secrets
}

function addPortalSecret(secrets: LinuxBrowserSecrets, secret: Buffer): void {
  if (secret.length > 0 && !secrets.portalSecrets.some((known) => known.equals(secret))) {
    secrets.portalSecrets.push(secret)
  }
}

async function readSecretService(lookup: Lookup): Promise<void> {
  const { connection, query, secrets } = lookup
  const [, rawSession] = await connection.call({
    ...SECRET_SERVICE,
    member: 'OpenSession',
    signature: 'sv',
    body: ['plain', ['s', '']]
  })
  const session = dbusString(rawSession)
  try {
    if (!secrets.password) {
      const passwordQueries: Record<string, string>[] = [
        { service: query.keychainService, account: query.keychainAccount },
        ...query.applications.map((application) => ({ application }))
      ]
      for (const attributes of passwordQueries) {
        const secret = await searchSecret(lookup, session, attributes, 'failure')
        if (secret) {
          secrets.password = secret
          break
        }
      }
    }
    for (const appId of query.portalAppIds) {
      // gnome-keyring's RetrieveSecret store; its items are readable only through Service.GetSecrets.
      const secret = await searchSecret(
        lookup,
        session,
        { 'xdg:schema': 'org.freedesktop.portal.Secret', app_id: appId },
        'portalFailure'
      )
      if (secret) {
        addPortalSecret(secrets, secret)
      }
    }
  } finally {
    await connection
      .call({
        destination: SECRET_SERVICE.destination,
        path: session,
        interface: 'org.freedesktop.Secret.Session',
        member: 'Close'
      })
      .catch(() => {})
  }
}

async function searchSecret(
  lookup: Lookup,
  session: string,
  attributes: Record<string, string>,
  failureField: 'failure' | 'portalFailure'
): Promise<Buffer | null> {
  const { connection, secrets } = lookup
  const [rawUnlocked, rawLocked] = await connection.call({
    ...SECRET_SERVICE,
    member: 'SearchItems',
    signature: 'a{ss}',
    body: [Object.entries(attributes)]
  })
  let items = dbusStringArray(rawUnlocked)
  const locked = dbusStringArray(rawLocked)
  if (items.length === 0 && locked.length > 0) {
    secrets[failureField] = 'keyring-locked'
    // A dismissed unlock prompt is not shown again for the remaining lookups.
    if (lookup.promptDismissed) {
      return null
    }
    lookup.promptDismissed = true
    items = await unlockSecretItems(connection, locked, lookup.deadline)
    if (items.length === 0) {
      return null
    }
    lookup.promptDismissed = false
    secrets[failureField] = undefined
  }
  if (items.length === 0) {
    return null
  }
  const [rawValues] = await connection.call({
    ...SECRET_SERVICE,
    member: 'GetSecrets',
    signature: 'aoo',
    body: [items, session]
  })
  // a{o(oayays)}: each item path maps to (session, parameters, value, content type).
  const byPath = new Map(
    dbusArray(rawValues).map((entry) => {
      const [path, secret] = dbusArray(entry)
      return [dbusString(path), dbusBuffer(dbusArray(secret)[2])] as const
    })
  )
  for (const item of items) {
    const value = byPath.get(item)
    if (value && value.length > 0) {
      return value
    }
  }
  return null
}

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

async function readKWallet(
  { connection, query, secrets, deadline }: Lookup,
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
