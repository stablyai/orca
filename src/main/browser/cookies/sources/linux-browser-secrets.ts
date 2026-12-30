import {
  openSessionBus,
  type DbusSessionConnection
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
  const connection = await openSessionBus(Math.min(deadline, Date.now() + CALL_TIMEOUT_MS))
  if (!connection) {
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
      dismissedPromptOwner: null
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

type LockedQuery = {
  kind: 'password' | 'portal'
  items: string[]
  failureField: 'failure' | 'portalFailure'
}

async function readSecretService(lookup: Lookup): Promise<void> {
  const { connection, query, secrets } = lookup
  const owner = await connection.resolveOwner(SECRET_SERVICE.destination, {
    timeoutMs: Math.min(CALL_TIMEOUT_MS, Math.max(1, lookup.deadline - Date.now()))
  })
  const [, rawSession] = await connection.call({
    ...SECRET_SERVICE,
    destination: owner,
    member: 'OpenSession',
    signature: 'sv',
    body: ['plain', ['s', '']]
  })
  const session = dbusString(rawSession)
  const passwordQueries: Record<string, string>[] = [
    { service: query.keychainService, account: query.keychainAccount },
    ...query.applications.map((application) => ({ application }))
  ]
  // gnome-keyring's RetrieveSecret store; its items are readable only through Service.GetSecrets.
  const portalQueries = query.portalAppIds.map((appId) => ({
    'xdg:schema': 'org.freedesktop.portal.Secret',
    app_id: appId
  }))
  const lockedQueue: LockedQuery[] = []
  try {
    // Pass 1: read everything already unlocked before any prompt can stall the lookup budget.
    for (const attributes of passwordQueries) {
      if (secrets.password) {
        break
      }
      const values = await searchUnlockedSecrets(
        lookup,
        owner,
        session,
        attributes,
        'password',
        'failure',
        lockedQueue
      )
      secrets.password = values[0] ?? null
    }
    for (const attributes of portalQueries) {
      const values = await searchUnlockedSecrets(
        lookup,
        owner,
        session,
        attributes,
        'portal',
        'portalFailure',
        lockedQueue
      )
      for (const secret of values) {
        addPortalSecret(secrets, secret)
      }
    }
    // Pass 2: unlock only the items that were locked in pass 1.
    for (const entry of lockedQueue) {
      if ((entry.kind === 'password' && secrets.password) || lookup.promptFailed) {
        continue
      }
      const values = await unlockAndReadSecrets(lookup, owner, session, entry)
      if (entry.kind === 'password') {
        secrets.password = values[0] ?? null
      } else {
        for (const secret of values) {
          addPortalSecret(secrets, secret)
        }
      }
    }
  } finally {
    await connection
      .call({
        destination: owner,
        path: session,
        interface: 'org.freedesktop.Secret.Session',
        member: 'Close'
      })
      .catch(() => {})
  }
}

/** One query's failure is recorded and never stops the remaining queries. */
async function searchUnlockedSecrets(
  lookup: Lookup,
  owner: string,
  session: string,
  attributes: Record<string, string>,
  kind: 'password' | 'portal',
  failureField: 'failure' | 'portalFailure',
  lockedQueue: LockedQuery[]
): Promise<Buffer[]> {
  let unlocked: string[]
  let locked: string[]
  try {
    const [rawUnlocked, rawLocked] = await lookup.connection.call({
      ...SECRET_SERVICE,
      destination: owner,
      member: 'SearchItems',
      signature: 'a{ss}',
      body: [Object.entries(attributes)]
    })
    unlocked = dbusStringArray(rawUnlocked)
    locked = dbusStringArray(rawLocked)
  } catch {
    lookup.secrets[failureField] ??= 'key-unavailable'
    return []
  }
  let values: Buffer[] = []
  if (unlocked.length > 0) {
    try {
      values = await readItemSecrets(lookup.connection, owner, session, unlocked)
    } catch {
      lookup.secrets[failureField] ??= 'key-unavailable'
    }
  }
  // Keep locked matches for pass 2 whenever we still need a password, or for portal keys where another collection may hold the current secret.
  if (locked.length > 0 && (kind === 'portal' || values.length === 0)) {
    lookup.secrets[failureField] = 'keyring-locked'
    lockedQueue.push({ kind, items: locked, failureField })
  }
  return values
}

async function unlockAndReadSecrets(
  lookup: Lookup,
  owner: string,
  session: string,
  entry: LockedQuery
): Promise<Buffer[]> {
  try {
    // Re-assert keyring-locked before prompting in case an earlier unlocked item yielded an empty value.
    lookup.secrets[entry.failureField] = 'keyring-locked'
    // A failed or dismissed unlock prompt is not shown again for the remaining lookups.
    lookup.promptFailed = true
    const unlock = await unlockSecretItems(lookup.connection, entry.items, lookup.deadline, owner)
    if (unlock.dismissed) {
      lookup.dismissedPromptOwner = owner
    } else if (!unlock.prompted) {
      // No prompt was shown (e.g. item already unlocked or vanished), so do not suppress later locked items.
      lookup.promptFailed = false
    }
    if (unlock.items.length === 0) {
      return []
    }
    if (!unlock.dismissed) {
      lookup.promptFailed = false
    }
    const values = await readItemSecrets(lookup.connection, owner, session, unlock.items)
    if (values.length > 0 || !unlock.dismissed) {
      lookup.secrets[entry.failureField] = undefined
    }
    return values
  } catch {
    lookup.secrets[entry.failureField] ??= 'key-unavailable'
    return []
  }
}

async function readItemSecrets(
  connection: DbusSessionConnection,
  owner: string,
  session: string,
  items: string[]
): Promise<Buffer[]> {
  const [rawValues] = await connection.call({
    ...SECRET_SERVICE,
    destination: owner,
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
  const values: Buffer[] = []
  for (const item of items) {
    const value = byPath.get(item)
    if (value && value.length > 0) {
      values.push(value)
    }
  }
  return values
}
