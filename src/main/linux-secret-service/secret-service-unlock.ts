import type { DbusSessionConnection } from './dbus-session-connection'
import { dbusString, dbusStringArray } from './dbus-wire-types'

export const SECRET_SERVICE = {
  destination: 'org.freedesktop.secrets',
  path: '/org/freedesktop/secrets',
  interface: 'org.freedesktop.Secret.Service'
}

export type UnlockResult = {
  // Items now unlocked, including those Unlock opened before any prompt.
  items: string[]
  // The user dismissed the provider's unlock prompt.
  dismissed: boolean
}

/** Unlocks items, showing the provider's unlock prompt when one is needed. */
export async function unlockSecretItems(
  connection: DbusSessionConnection,
  items: string[],
  // Absolute time (ms since epoch) by which the user must answer the prompt.
  deadline: number
): Promise<UnlockResult> {
  const [rawUnlocked, rawPrompt] = await connection.call({
    ...SECRET_SERVICE,
    member: 'Unlock',
    signature: 'ao',
    body: [items]
  })
  const unlocked = dbusStringArray(rawUnlocked)
  const prompt = dbusString(rawPrompt)
  if (prompt === '/') {
    return { items: unlocked, dismissed: false }
  }
  const rule = `type='signal',interface='org.freedesktop.Secret.Prompt',member='Completed',path='${prompt}'`
  let timer: NodeJS.Timeout | undefined
  let stop = (): void => {}
  const completed = new Promise<[boolean, unknown]>((resolve, reject) => {
    timer = setTimeout(
      () => {
        stop()
        reject(new Error('Keyring unlock prompt timed out'))
      },
      Math.max(0, deadline - Date.now())
    )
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
  // The timeout may fire while the calls below are pending; it is still surfaced by the await further down.
  completed.catch(() => {})
  try {
    await busMatch(connection, 'AddMatch', rule)
    if (Date.now() >= deadline) {
      throw new Error('Keyring unlock prompt timed out')
    }
    await connection.call({
      destination: SECRET_SERVICE.destination,
      path: prompt,
      interface: 'org.freedesktop.Secret.Prompt',
      member: 'Prompt',
      signature: 's',
      body: ['']
    })
    const [dismissed, result] = await completed
    // Completed lists only the items the prompt unlocked, not those Unlock already returned.
    return dismissed
      ? { items: unlocked, dismissed: true }
      : { items: [...unlocked, ...dbusStringArray(result)], dismissed: false }
  } finally {
    clearTimeout(timer)
    stop()
    // Not awaited: the unlocked items shouldn't wait on cleanup; closing the connection drops the rule anyway.
    busMatch(connection, 'RemoveMatch', rule).catch(() => {})
  }
}

function busMatch(
  connection: DbusSessionConnection,
  member: 'AddMatch' | 'RemoveMatch',
  rule: string
): Promise<unknown[]> {
  return connection.call({
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member,
    signature: 's',
    body: [rule]
  })
}
