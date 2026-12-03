import {
  connectSystemBus,
  DbusCallError,
  resolveSystemBusSocketPath,
  type DbusSystemBusClient
} from './dbus-system-bus-client'
import type { DbusMessage } from './dbus-wire-decoder'

const DBUS_DEST = 'org.freedesktop.DBus'
const DBUS_PATH = '/org/freedesktop/DBus'
const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const LOGIN1_DEST = 'org.freedesktop.login1'
const LOGIN1_PATH = '/org/freedesktop/login1'
const LOGIN1_MANAGER_IFACE = 'org.freedesktop.login1.Manager'
const LOGIN1_USER_IFACE = 'org.freedesktop.login1.User'
const LOGIN1_SESSION_IFACE = 'org.freedesktop.login1.Session'
const SESSION_PATH_RE = /^\/org\/freedesktop\/login1\/session\/[A-Za-z0-9_]+$/
const DEFAULT_RECONNECT_DELAYS_MS = [1_000, 4_000, 16_000] as const

export type LinuxSessionLockObserverOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  uid?: number
  reconnectDelaysMs?: readonly number[]
}

export type LinuxSessionLockObserver = {
  isLocked(): boolean
  subscribe(listener: (locked: boolean) => void): () => void
}

const isServiceUnavailable = (error: unknown): boolean =>
  error instanceof DbusCallError &&
  (error.dbusName === 'org.freedesktop.DBus.Error.ServiceUnknown' ||
    error.dbusName === 'org.freedesktop.DBus.Error.NameHasNoOwner')

const asValidSessionPath = (value: unknown): string | null =>
  typeof value === 'string' && SESSION_PATH_RE.test(value) ? value : null

const readLogin1Property = (
  client: DbusSystemBusClient,
  path: string,
  iface: string,
  property: string
): Promise<unknown[]> =>
  client.call({
    destination: LOGIN1_DEST,
    path,
    iface: DBUS_PROPERTIES_IFACE,
    member: 'Get',
    signature: 'ss',
    args: [iface, property]
  })

async function resolveLoginSessionPath(
  client: DbusSystemBusClient,
  env: NodeJS.ProcessEnv,
  uid: number
): Promise<string | null> {
  for (const id of [env.XDG_SESSION_ID?.trim(), 'auto']) {
    if (!id) {
      continue
    }
    try {
      const [sessionPath] = await client.call({
        destination: LOGIN1_DEST,
        path: LOGIN1_PATH,
        iface: LOGIN1_MANAGER_IFACE,
        member: 'GetSession',
        signature: 's',
        args: [id]
      })
      const valid = asValidSessionPath(sessionPath)
      if (valid) {
        return valid
      }
    } catch (error) {
      if (isServiceUnavailable(error)) {
        return null
      }
    }
  }
  try {
    const [userPath] = await client.call({
      destination: LOGIN1_DEST,
      path: LOGIN1_PATH,
      iface: LOGIN1_MANAGER_IFACE,
      member: 'GetUser',
      signature: 'u',
      args: [uid]
    })
    if (typeof userPath !== 'string' || !userPath.startsWith('/')) {
      return null
    }
    const [display] = await readLogin1Property(client, userPath, LOGIN1_USER_IFACE, 'Display')
    return Array.isArray(display) ? asValidSessionPath(display[1]) : null
  } catch {
    return null
  }
}

export function createLinuxSessionLockObserver(
  options: LinuxSessionLockObserverOptions = {}
): LinuxSessionLockObserver {
  const reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS
  const listeners = new Set<{ listener: (locked: boolean) => void }>()
  let locked = false
  let generation = 0
  let established = false
  let reconnectAttempt = 0
  let client: DbusSystemBusClient | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null

  const setLocked = (next: boolean): void => {
    if (locked === next) {
      return
    }
    locked = next
    for (const { listener } of listeners) {
      try {
        listener(next)
      } catch {
        // Isolate observer listeners so one callback error never stalls lock updates.
      }
    }
  }

  const stop = (): void => {
    generation += 1
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    client?.close()
    client = null
    established = false
    reconnectAttempt = 0
    locked = false
  }

  const startConnection = (gen: number): void => {
    const env = options.env ?? process.env
    const socketPath = resolveSystemBusSocketPath(env)
    if (!socketPath) {
      return
    }
    const uid = options.uid ?? process.getuid?.() ?? 0
    let activeSessionPath: string | null = null
    let signalSeq = 0
    let settled = false

    const handleDisconnect = (): void => {
      if (settled || gen !== generation) {
        return
      }
      settled = true
      if (client === activeClient) {
        client = null
      }
      activeClient.close()
      setLocked(false)
      const delayMs =
        established && listeners.size > 0 ? reconnectDelaysMs[reconnectAttempt] : undefined
      if (delayMs === undefined) {
        return
      }
      reconnectAttempt += 1
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer)
      }
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (gen === generation && listeners.size > 0) {
          startConnection(gen)
        }
      }, delayMs)
      reconnectTimer.unref?.()
    }

    const handleSignal = (message: DbusMessage): void => {
      if (
        gen !== generation ||
        !activeSessionPath ||
        message.path !== activeSessionPath ||
        message.iface !== DBUS_PROPERTIES_IFACE ||
        message.member !== 'PropertiesChanged'
      ) {
        return
      }
      const [ifaceName, changed, invalidated] = message.body
      if (ifaceName !== LOGIN1_SESSION_IFACE) {
        return
      }
      const changedLockedHint = changed instanceof Map ? changed.get('LockedHint') : undefined
      if (typeof changedLockedHint === 'boolean') {
        signalSeq += 1
        setLocked(changedLockedHint)
      } else if (Array.isArray(invalidated) && invalidated.includes('LockedHint')) {
        const seq = ++signalSeq
        void readLogin1Property(activeClient, activeSessionPath, LOGIN1_SESSION_IFACE, 'LockedHint')
          .then(([hint]) => {
            if (gen === generation && signalSeq === seq && typeof hint === 'boolean') {
              setLocked(hint)
            }
          })
          .catch(() => {})
      }
    }

    const activeClient = connectSystemBus({
      socketPath,
      uid,
      onSignal: handleSignal,
      onClose: handleDisconnect
    })
    client = activeClient
    const callBus = (member: string, signature?: 's', args?: readonly string[]) =>
      activeClient.call({
        destination: DBUS_DEST,
        path: DBUS_PATH,
        iface: DBUS_DEST,
        member,
        signature,
        args
      })

    void (async () => {
      try {
        await activeClient.ready
        if (gen !== generation) {
          return
        }
        await callBus('Hello')
        const sessionPath =
          gen === generation ? await resolveLoginSessionPath(activeClient, env, uid) : null
        if (gen !== generation) {
          return
        }
        if (!sessionPath) {
          handleDisconnect()
          return
        }
        activeSessionPath = sessionPath
        await callBus('AddMatch', 's', [
          `type='signal',sender='${LOGIN1_DEST}',interface='${DBUS_PROPERTIES_IFACE}',member='PropertiesChanged',path='${sessionPath}',arg0='${LOGIN1_SESSION_IFACE}'`
        ])
        if (gen !== generation) {
          return
        }
        established = true
        reconnectAttempt = 0
        const seqBeforeGet = signalSeq
        const [initialHint] = await readLogin1Property(
          activeClient,
          sessionPath,
          LOGIN1_SESSION_IFACE,
          'LockedHint'
        )
        if (gen === generation && signalSeq === seqBeforeGet && typeof initialHint === 'boolean') {
          setLocked(initialHint)
        }
      } catch {
        handleDisconnect()
      }
    })()
  }

  return {
    isLocked: () => ((options.platform ?? process.platform) === 'linux' ? locked : false),
    subscribe: (listener) => {
      if ((options.platform ?? process.platform) !== 'linux') {
        return () => {}
      }
      const entry = { listener }
      const wasEmpty = listeners.size === 0
      listeners.add(entry)
      if (wasEmpty) {
        generation += 1
        startConnection(generation)
      }
      return () => {
        if (!listeners.delete(entry)) {
          return
        }
        if (listeners.size === 0) {
          stop()
        }
      }
    }
  }
}

const defaultObserver = createLinuxSessionLockObserver()

export const isLinuxSessionLocked = (): boolean => defaultObserver.isLocked()
export const subscribeLinuxSessionLock = (listener: (locked: boolean) => void): (() => void) =>
  defaultObserver.subscribe(listener)
