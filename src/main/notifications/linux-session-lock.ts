import {
  connectSystemBus,
  resolveSystemBusSocketPaths,
  type DbusSystemBusClient
} from './dbus-system-bus-client'
import type { DbusMessage } from './dbus-wire-decoder'
import {
  DBUS_PROPERTIES_IFACE,
  LOGIN1_DEST,
  LOGIN1_SESSION_IFACE,
  readLogin1Property,
  resolveLoginSessionPath
} from './login1-session-resolver'

const DBUS_DEST = 'org.freedesktop.DBus'
const DBUS_PATH = '/org/freedesktop/DBus'
const DEFAULT_RECONNECT_DELAYS_MS = [1_000, 4_000, 16_000, 60_000] as const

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

const callBus = (
  client: DbusSystemBusClient,
  member: string,
  signature?: 's',
  args?: readonly string[]
): Promise<unknown[]> =>
  client.call({
    destination: DBUS_DEST,
    path: DBUS_PATH,
    iface: DBUS_DEST,
    member,
    signature,
    args
  })

export function createLinuxSessionLockObserver(
  options: LinuxSessionLockObserverOptions = {}
): LinuxSessionLockObserver {
  const reconnectDelaysMs = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS
  const listeners = new Set<{ listener: (locked: boolean) => void }>()
  let locked = false
  let generation = 0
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
    reconnectAttempt = 0
    locked = false
  }

  const startConnection = (
    gen: number,
    candidatePaths?: readonly string[],
    addrIndex = 0
  ): void => {
    const env = options.env ?? process.env
    const socketPaths = candidatePaths ?? resolveSystemBusSocketPaths(env)
    const socketPath = socketPaths[addrIndex]
    if (!socketPath) {
      return
    }
    const uid = options.uid ?? process.getuid?.() ?? 0
    let activeSessionPath: string | null = null
    let login1Owner: string | null = null
    let ownerSeq = 0
    let signalSeq = 0
    let connectedToBus = false
    let settled = false
    const isActive = (): boolean => !settled && gen === generation

    const handleDisconnect = (): void => {
      if (!isActive()) {
        return
      }
      settled = true
      if (client === activeClient) {
        client = null
      }
      activeClient.close()
      setLocked(false)
      if (!connectedToBus && addrIndex + 1 < socketPaths.length) {
        startConnection(gen, socketPaths, addrIndex + 1)
        return
      }
      if (listeners.size === 0 || reconnectDelaysMs.length === 0) {
        return
      }
      const delayMs = reconnectDelaysMs[Math.min(reconnectAttempt, reconnectDelaysMs.length - 1)]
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

    const refreshLockedHint = (sessionPath: string): void => {
      const seq = ++signalSeq
      void readLogin1Property(activeClient, sessionPath, LOGIN1_SESSION_IFACE, 'LockedHint')
        .then(([hint]) => {
          if (isActive() && signalSeq === seq && typeof hint === 'boolean') {
            setLocked(hint)
          }
        })
        .catch(() => {})
    }

    const handleSignal = (message: DbusMessage): void => {
      if (!isActive()) {
        return
      }
      if (
        message.sender === DBUS_DEST &&
        message.iface === DBUS_DEST &&
        message.member === 'NameOwnerChanged' &&
        message.body[0] === LOGIN1_DEST
      ) {
        ownerSeq += 1
        signalSeq += 1
        const nextOwner =
          typeof message.body[2] === 'string' && message.body[2].length > 0 ? message.body[2] : null
        login1Owner = nextOwner
        if (!nextOwner) {
          setLocked(false)
        } else if (activeSessionPath) {
          refreshLockedHint(activeSessionPath)
        }
        return
      }
      if (
        !activeSessionPath ||
        !login1Owner ||
        message.sender !== login1Owner ||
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
        refreshLockedHint(activeSessionPath)
      }
    }

    const activeClient = connectSystemBus({
      socketPath,
      uid,
      onSignal: handleSignal,
      onClose: handleDisconnect
    })
    client = activeClient

    void (async () => {
      try {
        await activeClient.ready
        if (!isActive()) {
          return
        }
        connectedToBus = true
        await callBus(activeClient, 'Hello')
        if (!isActive()) {
          return
        }
        const sessionPath = await resolveLoginSessionPath(activeClient, env, uid)
        if (!isActive()) {
          return
        }
        if (!sessionPath) {
          handleDisconnect()
          return
        }
        await callBus(activeClient, 'AddMatch', 's', [
          `type='signal',sender='${DBUS_DEST}',interface='${DBUS_DEST}',member='NameOwnerChanged',arg0='${LOGIN1_DEST}'`
        ])
        if (!isActive()) {
          return
        }
        const ownerSeqBefore = ownerSeq
        const [owner] = await callBus(activeClient, 'GetNameOwner', 's', [LOGIN1_DEST])
        if (!isActive()) {
          return
        }
        if (ownerSeq === ownerSeqBefore) {
          login1Owner = typeof owner === 'string' && owner.length > 0 ? owner : null
        }
        if (!login1Owner) {
          handleDisconnect()
          return
        }
        activeSessionPath = sessionPath
        await callBus(activeClient, 'AddMatch', 's', [
          `type='signal',sender='${LOGIN1_DEST}',interface='${DBUS_PROPERTIES_IFACE}',member='PropertiesChanged',path='${sessionPath}',arg0='${LOGIN1_SESSION_IFACE}'`
        ])
        if (!isActive()) {
          return
        }
        const seqBeforeGet = signalSeq
        const [initialHint] = await readLogin1Property(
          activeClient,
          sessionPath,
          LOGIN1_SESSION_IFACE,
          'LockedHint'
        )
        if (!isActive()) {
          return
        }
        reconnectAttempt = 0
        if (signalSeq === seqBeforeGet && typeof initialHint === 'boolean') {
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
