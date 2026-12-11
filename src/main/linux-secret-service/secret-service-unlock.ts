import { DBUS_DAEMON, type DbusSessionConnection } from './dbus-session-connection'
import { dbusString, dbusStringArray } from './dbus-wire-types'

export const SECRET_SERVICE = {
  destination: 'org.freedesktop.secrets',
  path: '/org/freedesktop/secrets',
  interface: 'org.freedesktop.Secret.Service'
}

export type UnlockResult = { items: string[]; dismissed: boolean }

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
    return { items: unlocked, dismissed: false }
  }
  if (owner.includes("'") || prompt.includes("'")) {
    throw new Error('Invalid D-Bus sender or prompt path')
  }
  remaining()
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
    timer = setTimeout(
      () => fail(new Error('Keyring unlock prompt timed out')),
      Math.max(0, deadline - Date.now())
    )
    stopClose = connection.onClose(fail)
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
  })
  completed.catch(() => {})
  let matchStarted = false
  try {
    matchStarted = true
    await connection.call({
      ...DBUS_DAEMON,
      member: 'AddMatch',
      signature: 's',
      body: [rule],
      timeoutMs: remaining()
    })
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
      ? { items: unlocked, dismissed: true }
      : { items: [...unlocked, ...dbusStringArray(result)], dismissed: false }
  } finally {
    cleanup()
    if (matchStarted) {
      // Not awaited: the unlocked items shouldn't wait on cleanup; closing the connection drops the rule anyway.
      connection
        .call({
          ...DBUS_DAEMON,
          member: 'RemoveMatch',
          signature: 's',
          body: [rule],
          timeoutMs: 1_000
        })
        .catch(() => {})
    }
  }
}
