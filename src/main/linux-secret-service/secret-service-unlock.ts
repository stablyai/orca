import type { DbusSessionConnection } from './dbus-session-connection'
import { dbusString, dbusStringArray } from './dbus-wire-types'

export const SECRET_SERVICE = {
  destination: 'org.freedesktop.secrets',
  path: '/org/freedesktop/secrets',
  interface: 'org.freedesktop.Secret.Service'
}

/** Unlocks items, showing the provider's unlock prompt; returns [] if it is dismissed. */
export async function unlockSecretItems(
  connection: DbusSessionConnection,
  items: string[],
  promptTimeoutMs: number
): Promise<string[]> {
  const [rawUnlocked, rawPrompt] = await connection.call({
    ...SECRET_SERVICE,
    member: 'Unlock',
    signature: 'ao',
    body: [items]
  })
  const unlocked = dbusStringArray(rawUnlocked)
  const prompt = dbusString(rawPrompt)
  if (prompt === '/') {
    return unlocked
  }
  let timer: NodeJS.Timeout | undefined
  let stop = (): void => {}
  const completed = new Promise<[boolean, unknown]>((resolve, reject) => {
    timer = setTimeout(() => {
      stop()
      reject(new Error('Keyring unlock prompt timed out'))
    }, promptTimeoutMs)
    stop = connection.onSignal((message) => {
      if (
        message.path === prompt &&
        message.interface === 'org.freedesktop.Secret.Prompt' &&
        message.member === 'Completed'
      ) {
        clearTimeout(timer)
        stop()
        resolve([message.body[0] === true, message.body[1]])
      }
    })
  })
  try {
    await promptUser(connection, prompt)
  } catch (error) {
    clearTimeout(timer)
    stop()
    throw error
  }
  const [dismissed, result] = await completed
  return dismissed ? [] : dbusStringArray(result)
}

async function promptUser(connection: DbusSessionConnection, prompt: string): Promise<void> {
  await connection.call({
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'AddMatch',
    signature: 's',
    body: [
      `type='signal',interface='org.freedesktop.Secret.Prompt',member='Completed',path='${prompt}'`
    ]
  })
  await connection.call({
    destination: SECRET_SERVICE.destination,
    path: prompt,
    interface: 'org.freedesktop.Secret.Prompt',
    member: 'Prompt',
    signature: 's',
    body: ['']
  })
}
