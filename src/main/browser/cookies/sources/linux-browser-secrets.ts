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
  dbusString,
  dbusStringArray
} from '../../../linux-secret-service/dbus-wire-types'
import { readKWallet } from './linux-browser-kwallet'
import {
  addPortalSecret,
  type LinuxBrowserSecretQuery,
  type LinuxBrowserSecrets,
  type Lookup
} from './linux-browser-secret-lookup'

const CALL_TIMEOUT_MS = 5_000
// Unlock prompts and wallet dialogs wait for the user; the whole lookup stays inside remote imports' 30 s budget.
const LOOKUP_BUDGET_MS = 25_000

export function isKdeDesktopSession(): boolean {
  const desktop = `${process.env.XDG_CURRENT_DESKTOP ?? ''} ${process.env.DESKTOP_SESSION ?? ''}`
  return process.env.KDE_FULL_SESSION === 'true' || /\bkde\b|\bplasma\b/i.test(desktop)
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
    const lookup: Lookup = {
      connection,
      query,
      secrets,
      deadline,
      promptFailed: false,
      promptDismissed: false
    }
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
    // A failed or dismissed unlock prompt is not shown again for the remaining lookups.
    if (lookup.promptFailed) {
      return null
    }
    lookup.promptFailed = true
    items = await unlockSecretItems(connection, locked, lookup.deadline)
    if (items.length === 0) {
      lookup.promptDismissed = true
      return null
    }
    lookup.promptFailed = false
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
