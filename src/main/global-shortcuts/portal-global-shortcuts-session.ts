import { randomBytes } from 'node:crypto'
import type * as DbusConnectionModule from '../linux-secret-service/dbus-session-connection'
import type { DbusSessionConnection } from '../linux-secret-service/dbus-session-connection'
import type * as DbusWireTypesModule from '../linux-secret-service/dbus-wire-types'
import type { DbusMessage } from '../linux-secret-service/dbus-wire-types'

type Dbus = typeof DbusConnectionModule & typeof DbusWireTypesModule

// The D-Bus client is bundled with the browser hub, so it loads on demand instead of tying callers to that chunk.
async function loadDbus(): Promise<Dbus> {
  const [connection, types] = await Promise.all([
    import('../linux-secret-service/dbus-session-connection'),
    import('../linux-secret-service/dbus-wire-types')
  ])
  return { ...connection, ...types }
}

// https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.GlobalShortcuts.html
const PORTAL = {
  destination: 'org.freedesktop.portal.Desktop',
  path: '/org/freedesktop/portal/desktop'
} as const
const GLOBAL_SHORTCUTS = 'org.freedesktop.portal.GlobalShortcuts'
const REQUEST = 'org.freedesktop.portal.Request'
const SESSION = 'org.freedesktop.portal.Session'
const CONNECT_TIMEOUT_MS = 5_000
// BindShortcuts answers once the user has confirmed the desktop's dialog.
const BIND_RESPONSE_TIMEOUT_MS = 5 * 60_000

export type PortalShortcut = { id: string; description: string; preferredTrigger: string }

export type PortalShortcutEvents = {
  onActivated: (shortcutId: string) => void
  onDeactivated: (shortcutId: string) => void
  onTriggerChanged: (shortcutId: string, trigger: string) => void
  /** The portal ended the session, restarted, or the bus connection dropped. */
  onClosed: (reason: string) => void
}

export class PortalUnavailableError extends Error {}
export class PortalDeclinedError extends Error {}

type Vardict = [string, unknown][]

function vardictValue(dbus: Dbus, dict: unknown, key: string): unknown {
  return (dbus.dbusArray(dict) as Vardict).find(([name]) => name === key)?.[1]
}

const token = (): string => `orca_${randomBytes(8).toString('hex')}`

/** One GlobalShortcuts session; closing it (or its bus connection) releases the shortcuts. */
export class PortalGlobalShortcutsSession {
  private constructor(
    private readonly dbus: Dbus,
    private readonly connection: DbusSessionConnection,
    private readonly owner: string,
    private readonly sessionHandle: string,
    /** ConfigureShortcuts needs portal version 2. */
    readonly canConfigure: boolean
  ) {}

  static async open(
    appId: string,
    events: PortalShortcutEvents
  ): Promise<PortalGlobalShortcutsSession> {
    const dbus = await loadDbus()
    const connection = await dbus.openSessionBus(Date.now() + CONNECT_TIMEOUT_MS)
    if (!connection) {
      throw new PortalUnavailableError('No D-Bus session bus')
    }
    try {
      const owner = await connection.resolveOwner(PORTAL.destination).catch((error: unknown) => {
        throw new PortalUnavailableError(String(error))
      })
      const [version] = await connection.call({
        ...PORTAL,
        destination: owner,
        interface: 'org.freedesktop.DBus.Properties',
        member: 'Get',
        signature: 'ss',
        body: [GLOBAL_SHORTCUTS, 'version']
      })
      // Host apps have no sandbox id; registering names the app so the desktop can remember its shortcuts.
      await connection
        .call({
          ...PORTAL,
          destination: owner,
          interface: 'org.freedesktop.host.portal.Registry',
          member: 'Register',
          signature: 'sa{sv}',
          body: [appId, []]
        })
        .catch(() => {})
      for (const rule of [
        `type='signal',sender='${owner}',interface='${REQUEST}'`,
        `type='signal',sender='${owner}',interface='${GLOBAL_SHORTCUTS}'`,
        `type='signal',sender='${owner}',interface='${SESSION}',member='Closed'`,
        `type='signal',sender='${dbus.DBUS_DAEMON.destination}',member='NameOwnerChanged',arg0='${PORTAL.destination}'`
      ]) {
        await addMatch(dbus, connection, rule)
      }
      const created = await portalRequest(
        dbus,
        connection,
        owner,
        'CreateSession',
        'a{sv}',
        (handle) => [
          [
            ['handle_token', ['s', handle]],
            ['session_handle_token', ['s', token()]]
          ]
        ]
      )
      const session = new PortalGlobalShortcutsSession(
        dbus,
        connection,
        owner,
        dbus.dbusString(vardictValue(dbus, created, 'session_handle')),
        typeof version === 'number' && version >= 2
      )
      session.listen(events)
      return session
    } catch (error) {
      connection.close()
      if (
        error instanceof dbus.DbusError &&
        (error.errorName === 'org.freedesktop.DBus.Error.UnknownMethod' ||
          error.errorName === 'org.freedesktop.DBus.Error.UnknownInterface' ||
          error.errorName === 'org.freedesktop.DBus.Error.UnknownProperty' ||
          error.errorName === 'org.freedesktop.DBus.Error.InvalidArgs' ||
          error.errorName === 'org.freedesktop.DBus.Error.ServiceUnknown')
      ) {
        throw new PortalUnavailableError(error.message)
      }
      throw error
    }
  }

  /** Opens the desktop's settings for this app's shortcuts. */
  async configure(): Promise<void> {
    await this.connection.call({
      ...PORTAL,
      destination: this.owner,
      interface: GLOBAL_SHORTCUTS,
      member: 'ConfigureShortcuts',
      signature: 'osa{sv}',
      body: [this.sessionHandle, '', []]
    })
  }

  /** Binds the session's complete list; resolves with the key the desktop assigned to each id, empty for none. */
  async bind(shortcuts: readonly PortalShortcut[]): Promise<Map<string, string>> {
    const results = await portalRequest(
      this.dbus,
      this.connection,
      this.owner,
      'BindShortcuts',
      'oa(sa{sv})sa{sv}',
      (handle) => [
        this.sessionHandle,
        shortcuts.map((shortcut) => [
          shortcut.id,
          [
            ['description', ['s', shortcut.description]],
            // Optional in the spec; omitted when the Orca binding has no XDG form.
            ...(shortcut.preferredTrigger
              ? [['preferred_trigger', ['s', shortcut.preferredTrigger]]]
              : [])
          ]
        ]),
        '',
        [['handle_token', ['s', handle]]]
      ],
      BIND_RESPONSE_TIMEOUT_MS
    )
    const bound = vardictValue(this.dbus, results, 'shortcuts') ?? []
    return new Map(
      (this.dbus.dbusArray(bound) as [string, unknown][]).map(([id, props]) => [
        id,
        triggerDescription(this.dbus, props)
      ])
    )
  }

  close(): void {
    this.connection.close()
  }

  private listen(events: PortalShortcutEvents): void {
    this.connection.onSignal((message: DbusMessage) => {
      // Only the bus daemon may report an owner change, and only the portal may end its session.
      if (
        message.sender === this.dbus.DBUS_DAEMON.destination &&
        message.interface === this.dbus.DBUS_DAEMON.interface &&
        message.path === this.dbus.DBUS_DAEMON.path &&
        message.member === 'NameOwnerChanged' &&
        message.body[0] === PORTAL.destination
      ) {
        events.onClosed('The desktop portal restarted')
        return
      }
      if (message.sender !== this.owner) {
        return
      }
      if (
        message.interface === SESSION &&
        message.member === 'Closed' &&
        message.path === this.sessionHandle
      ) {
        events.onClosed('The desktop portal closed the session')
        return
      }
      if (message.interface !== GLOBAL_SHORTCUTS || message.body[0] !== this.sessionHandle) {
        return
      }
      const id = message.body[1]
      if (message.member === 'Activated' && typeof id === 'string') {
        events.onActivated(id)
      } else if (message.member === 'Deactivated' && typeof id === 'string') {
        events.onDeactivated(id)
      } else if (message.member === 'ShortcutsChanged') {
        for (const [changed, props] of this.dbus.dbusArray(id) as [string, unknown][]) {
          events.onTriggerChanged(changed, triggerDescription(this.dbus, props))
        }
      }
    })
    this.connection.onClose((error) => events.onClosed(error.message))
  }
}

/** The desktop's name for the assigned keys, empty when it has none. */
function triggerDescription(dbus: Dbus, props: unknown): string {
  const description = vardictValue(dbus, props, 'trigger_description')
  return typeof description === 'string' ? description : ''
}

function addMatch(dbus: Dbus, connection: DbusSessionConnection, rule: string): Promise<unknown[]> {
  return connection.call({ ...dbus.DBUS_DAEMON, member: 'AddMatch', signature: 's', body: [rule] })
}

/** Calls a portal method that answers through a Request object's Response signal. */
async function portalRequest(
  dbus: Dbus,
  connection: DbusSessionConnection,
  owner: string,
  member: string,
  signature: string,
  body: (handleToken: string) => unknown[],
  timeoutMs = CONNECT_TIMEOUT_MS
): Promise<unknown> {
  const handleToken = token()
  const sender = connection.uniqueName.replace(/^:/, '').replace(/\./g, '_')
  const paths = new Set([`${PORTAL.path}/request/${sender}/${handleToken}`])
  let stop = (): void => {}
  const response = new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      stop()
      reject(new Error(`${member} got no answer`))
    }, timeoutMs)
    const stopSignal = connection.onSignal((message) => {
      if (
        message.sender !== owner ||
        message.interface !== REQUEST ||
        message.member !== 'Response' ||
        !message.path ||
        !paths.has(message.path)
      ) {
        return
      }
      stop()
      const [code, results] = message.body
      if (code === 0) {
        resolve(results)
      } else if (code === 1) {
        reject(new PortalDeclinedError(`${member} was cancelled`))
      } else {
        reject(new Error(`${member} failed (response ${String(code)})`))
      }
    })
    const stopClose = connection.onClose((error) => {
      stop()
      reject(error)
    })
    stop = () => {
      clearTimeout(timer)
      stopSignal()
      stopClose()
    }
  })
  response.catch(() => {})
  try {
    const [handle] = await connection.call({
      ...PORTAL,
      destination: owner,
      interface: GLOBAL_SHORTCUTS,
      member,
      signature,
      body: body(handleToken)
    })
    // Portals before 0.9 picked their own request path.
    paths.add(dbus.dbusString(handle))
  } catch (error) {
    stop()
    throw error
  }
  return response
}
