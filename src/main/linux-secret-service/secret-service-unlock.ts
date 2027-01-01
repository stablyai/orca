import { runProcess } from '@orca/process-host'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { DBUS_DAEMON, openSessionBus, type DbusSessionConnection } from './dbus-session-connection'
import { dbusString, dbusStringArray } from './dbus-wire-types'
import { NO_SESSION_BUS_ADDRESSES } from './session-bus-environment'

export const SECRET_SERVICE = {
  destination: 'org.freedesktop.secrets',
  path: '/org/freedesktop/secrets',
  interface: 'org.freedesktop.Secret.Service'
}

const DEFAULT_COLLECTION = '/org/freedesktop/secrets/aliases/default'
const PROBE_TIMEOUT_MS = 1500
type CollectionState = 'unlocked' | 'locked' | 'unavailable'

// SearchItems returns matching object paths in separate unlocked and locked arrays.
const GDBUS_PATHS = String.raw`(?:@ao \[\]|\[objectpath '(?:\/\w+)+'(?:, '(?:\/\w+)+')*\])`
const DBUS_SEND_PATHS = String.raw`array \[(?: object path "(?:\/\w+)+")* \]`
const GDBUS_SEARCH = new RegExp(`^\\(${GDBUS_PATHS}, (${GDBUS_PATHS})\\)$`)
const DBUS_SEND_SEARCH = new RegExp(`^${DBUS_SEND_PATHS} (${DBUS_SEND_PATHS})$`)

// GLib also resolves TCP and autolaunch transports.
function probeGlibBus(deadline: number, application: string): Promise<CollectionState> {
  // A child ignoring SIGTERM can take two more seconds to reap. Do not hold up navigation.
  return withTimeout(
    callProbe(deadline, 'gdbus', application),
    deadline - Date.now(),
    'unavailable'
  )
}

async function callProbe(
  deadline: number,
  program: 'gdbus' | 'dbus-send',
  application: string,
  member: 'Unlock' | 'SearchItems' = 'Unlock'
): Promise<CollectionState> {
  const timeoutMs = deadline - Date.now()
  if (timeoutMs <= 0) {
    return 'unavailable'
  }
  const method = `${SECRET_SERVICE.interface}.${member}`
  const args =
    program === 'gdbus'
      ? [
          'call',
          '--session',
          '--dest',
          SECRET_SERVICE.destination,
          '--object-path',
          SECRET_SERVICE.path,
          '--method',
          method,
          member === 'Unlock' ? `['${DEFAULT_COLLECTION}']` : `{'application': '${application}'}`
        ]
      : [
          '--session',
          '--print-reply',
          `--reply-timeout=${timeoutMs}`,
          `--dest=${SECRET_SERVICE.destination}`,
          SECRET_SERVICE.path,
          method,
          member === 'Unlock'
            ? `array:objpath:${DEFAULT_COLLECTION}`
            : `dict:string:string:application,${application}`
        ]
  let result
  try {
    // SearchItems returns one object path per matching item.
    const maxOutputBytes = member === 'SearchItems' ? 64 * 1024 : 1024
    result = await runProcess({ program, args, timeoutMs, maxOutputBytes })
  } catch (error) {
    // Portable installs may ship dbus-send without the GLib command line tools.
    if (
      program === 'gdbus' &&
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'EACCES')
    ) {
      return callProbe(deadline, 'dbus-send', application, member)
    }
    return 'unavailable'
  }
  if (result.code !== 0 || result.timedOut || result.outputTruncated || deadline <= Date.now()) {
    return 'unavailable'
  }
  let reply = result.stdout.trim()
  if (program === 'dbus-send') {
    if (!reply.startsWith('method return ')) {
      return 'unavailable'
    }
    reply = reply
      .slice(reply.indexOf('\n') + 1)
      .trim()
      .replace(/\s+/g, ' ')
  }
  if (member === 'SearchItems') {
    const locked = (program === 'gdbus' ? GDBUS_SEARCH : DBUS_SEND_SEARCH).exec(reply)?.[1]
    if (!locked) {
      return 'unavailable'
    }
    return locked === '@ao []' || locked === 'array [ ]' ? 'unlocked' : 'locked'
  }
  if (program === 'dbus-send') {
    if (/^array \[ object path "(?:\/[a-zA-Z0-9_]+)+" \] object path "\/"$/.test(reply)) {
      return callProbe(deadline, program, application, 'SearchItems')
    }
    return /^array \[ \] object path "\/org\/freedesktop\/secrets\/prompt(?:\/[a-zA-Z0-9_]+)+"$/.test(
      reply
    )
      ? 'locked'
      : 'unavailable'
  }
  // A service may return the collection's canonical object path instead of its alias.
  if (/^\(\[objectpath '(?:\/[a-zA-Z0-9_]+)+'\], objectpath '\/'\)$/.test(reply)) {
    return callProbe(deadline, program, application, 'SearchItems')
  }
  return /^\(@ao \[\], objectpath '\/org\/freedesktop\/secrets\/prompt(?:\/[a-zA-Z0-9_]+)+'\)$/.test(
    reply
  )
    ? 'locked'
    : 'unavailable'
}

function isObjectPathList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((path) => typeof path === 'string' && /^(?:\/\w+)+$/u.test(path))
  )
}

// A passwordless collection can report Locked until opened. Never invoke the returned Prompt.
export async function probeApplicationWithoutPrompt(application: string): Promise<CollectionState> {
  // Pass only names representable verbatim by both command-line dictionary formats.
  if (!/^[\w .-]+$/.test(application)) {
    return 'unavailable'
  }
  const deadline = Date.now() + PROBE_TIMEOUT_MS
  const configured = process.env.DBUS_SESSION_BUS_ADDRESS
  const address = configured ?? ''
  const tcp = address.search(/(?:^|;)(?:nonce-)?tcp:/)
  if (tcp === 0 || /(?:^|;)autolaunch:/.test(address)) {
    return probeGlibBus(deadline, application)
  }
  // GLib only falls back to the runtime socket when the address is unset.
  if (configured !== undefined && NO_SESSION_BUS_ADDRESSES.includes(configured)) {
    return 'unavailable'
  }
  // A later Unix entry must not certify a different bus from the first one GLib would open.
  const env = tcp < 0 ? process.env : { DBUS_SESSION_BUS_ADDRESS: address.slice(0, tcp + 1) }
  const connection = await openSessionBus(deadline, env).catch(() => null)
  if (!connection) {
    return tcp > 0 ? probeGlibBus(deadline, application) : 'unavailable'
  }
  try {
    const reply = await connection.call({
      ...SECRET_SERVICE,
      member: 'Unlock',
      signature: 'ao',
      body: [[DEFAULT_COLLECTION]],
      timeoutMs: deadline - Date.now()
    })
    const [items, rawPrompt] = reply
    const prompt = dbusString(rawPrompt)
    if (reply.length !== 2 || !isObjectPathList(items) || deadline <= Date.now()) {
      return 'unavailable'
    }
    if (prompt !== '/') {
      return items.length === 0 && /^\/org\/freedesktop\/secrets\/prompt(?:\/\w+)+$/u.test(prompt)
        ? 'locked'
        : 'unavailable'
    }
    if (items.length !== 1) {
      return 'unavailable'
    }
    // libsecret tries to unlock every matching item, even outside the current default collection.
    const matches = await connection.call({
      ...SECRET_SERVICE,
      member: 'SearchItems',
      signature: 'a{ss}',
      body: [[['application', application]]],
      timeoutMs: deadline - Date.now()
    })
    if (matches.length !== 2 || !matches.every(isObjectPathList) || deadline <= Date.now()) {
      return 'unavailable'
    }
    return matches[1].length === 0 ? 'unlocked' : 'locked'
  } catch {
    return 'unavailable'
  } finally {
    connection.close()
  }
}

export type UnlockResult = { items: string[]; dismissed: boolean; prompted: boolean }

/** Unlocks items, showing the provider's unlock prompt when one is needed. */
export async function unlockSecretItems(
  connection: DbusSessionConnection,
  items: string[],
  deadline: number,
  serviceOwner?: string
): Promise<UnlockResult> {
  const remaining = (): number => {
    const ms = deadline - Date.now()
    if (ms <= 0) {
      throw new Error('Keyring unlock prompt timed out')
    }
    return ms
  }
  const owner = await connection.resolveOwner(serviceOwner ?? SECRET_SERVICE.destination, {
    timeoutMs: remaining()
  })
  const [rawUnlocked, rawPrompt] = await connection.call({
    ...SECRET_SERVICE,
    destination: owner,
    member: 'Unlock',
    signature: 'ao',
    body: [items],
    timeoutMs: remaining()
  })
  const unlocked = dbusStringArray(rawUnlocked)
  const prompt = dbusString(rawPrompt)
  if (prompt === '/') {
    return { items: unlocked, dismissed: false, prompted: false }
  }
  if (owner.includes("'") || prompt.includes("'")) {
    throw new Error('Invalid D-Bus sender or prompt path')
  }
  const addTimeout = remaining()
  const rule = `type='signal',sender='${owner}',interface='org.freedesktop.Secret.Prompt',member='Completed',path='${prompt}'`
  let timer: NodeJS.Timeout | undefined
  let stopSignal = (): void => {}
  let stopClose = (): void => {}
  const cleanup = (): void => {
    clearTimeout(timer)
    stopSignal()
    stopClose()
  }
  const completed = new Promise<[boolean, unknown]>((resolve, reject) => {
    const fail = (error: Error): void => {
      cleanup()
      reject(error)
    }
    timer = setTimeout(() => fail(new Error('Keyring unlock prompt timed out')), addTimeout)
    stopSignal = connection.onSignal((m) => {
      if (
        m.sender === owner &&
        m.path === prompt &&
        m.interface === 'org.freedesktop.Secret.Prompt' &&
        m.member === 'Completed'
      ) {
        cleanup()
        resolve([m.body[0] === true, m.body[1]])
      }
    })
    stopClose = connection.onClose(fail)
  })
  completed.catch(() => {})
  const match = (member: 'AddMatch' | 'RemoveMatch', timeoutMs: number): Promise<unknown[]> =>
    connection.call({ ...DBUS_DAEMON, member, signature: 's', body: [rule], timeoutMs })
  try {
    await match('AddMatch', addTimeout)
    await connection.call({
      destination: owner,
      path: prompt,
      interface: 'org.freedesktop.Secret.Prompt',
      member: 'Prompt',
      signature: 's',
      body: [''],
      timeoutMs: remaining()
    })
    const [dismissed, result] = await completed
    // Completed lists only the items the prompt unlocked, not those Unlock already returned.
    return dismissed
      ? { items: unlocked, dismissed: true, prompted: true }
      : { items: [...unlocked, ...dbusStringArray(result)], dismissed: false, prompted: true }
  } finally {
    cleanup()
    // Not awaited: the unlocked items shouldn't wait on cleanup; closing the connection drops the rule anyway.
    match('RemoveMatch', 1_000).catch(() => {})
  }
}
