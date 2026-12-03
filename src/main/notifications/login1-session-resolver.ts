import { DbusCallError, type DbusSystemBusClient } from './dbus-system-bus-client'

export const DBUS_PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
export const LOGIN1_DEST = 'org.freedesktop.login1'
export const LOGIN1_SESSION_IFACE = 'org.freedesktop.login1.Session'

const LOGIN1_PATH = '/org/freedesktop/login1'
const LOGIN1_MANAGER_IFACE = 'org.freedesktop.login1.Manager'
const LOGIN1_USER_IFACE = 'org.freedesktop.login1.User'
const SESSION_PATH_RE = /^\/org\/freedesktop\/login1\/session\/[A-Za-z0-9_]+$/

const isServiceUnavailable = (error: unknown): boolean =>
  error instanceof DbusCallError &&
  (error.dbusName === 'org.freedesktop.DBus.Error.ServiceUnknown' ||
    error.dbusName === 'org.freedesktop.DBus.Error.NameHasNoOwner')

const asValidSessionPath = (value: unknown): string | null =>
  typeof value === 'string' && SESSION_PATH_RE.test(value) ? value : null

export const readLogin1Property = (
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

export async function resolveLoginSessionPath(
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
