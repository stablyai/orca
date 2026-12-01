import { cursorAuthText, isSafeCursorSecret, type CursorLoginSnapshot } from './cursor-credential'

const ACCOUNT = 'cursor-user'
const ACCESS = 'cursor-access-token'
const REFRESH = 'cursor-refresh-token'
const API_KEY = 'cursor-api-key'
const NOT_FOUND = 44

export type SecurityCall = { args: string[]; stdin?: string }
export type SecurityResult = { code: number | null; stdout: string; stderr: string }

export type CursorMacosLogin = {
  read(): Promise<CursorLoginSnapshot | null>
  write(snapshot: CursorLoginSnapshot, expectedAccessToken: string | null): Promise<void>
  clear(expectedAccessToken: string | null): Promise<void>
}

export function createCursorMacosLogin(deps: {
  run: (call: SecurityCall) => Promise<SecurityResult>
  readAuthInfo: () => Promise<Record<string, unknown> | null>
  writeAuthInfo: (info: Record<string, unknown> | null) => Promise<void>
}): CursorMacosLogin {
  const readItem = async (service: string): Promise<string | null> => {
    const result = await deps.run({
      args: ['find-generic-password', '-s', service, '-a', ACCOUNT, '-w']
    })
    if (result.code === NOT_FOUND) {
      return null
    }
    if (result.code !== 0) {
      throw new Error('Could not read the Cursor login.')
    }
    const value = result.stdout.trim()
    return value.length > 0 ? value : null
  }

  const deleteItem = async (service: string): Promise<void> => {
    const result = await deps.run({
      args: ['delete-generic-password', '-s', service, '-a', ACCOUNT]
    })
    if (result.code !== 0 && result.code !== NOT_FOUND) {
      throw new Error('Could not update the Cursor login.')
    }
  }

  const readSnapshot = async (): Promise<CursorLoginSnapshot | null> => {
    const accessToken = await readItem(ACCESS)
    if (!accessToken) {
      return null
    }
    const [refreshToken, apiKey, authInfo] = await Promise.all([
      readItem(REFRESH),
      readItem(API_KEY),
      deps.readAuthInfo()
    ])
    return { accessToken, refreshToken, apiKey, authInfo }
  }

  const assertExpected = (
    current: CursorLoginSnapshot | null,
    expectedAccessToken: string | null
  ): void => {
    if ((current?.accessToken ?? null) !== expectedAccessToken) {
      throw new Error('The Cursor login changed before it could be updated.')
    }
  }

  const addLine = (service: string, secret: string): string => {
    if (!isSafeCursorSecret(secret)) {
      throw new Error('Cursor refused a login value that cannot be stored safely.')
    }
    return `add-generic-password -U -s ${service} -a ${ACCOUNT} -w ${secret}`
  }

  const putItems = async (snapshot: CursorLoginSnapshot): Promise<void> => {
    const lines = [addLine(ACCESS, snapshot.accessToken)]
    if (snapshot.refreshToken) {
      lines.push(addLine(REFRESH, snapshot.refreshToken))
    }
    if (snapshot.apiKey) {
      lines.push(addLine(API_KEY, snapshot.apiKey))
    }
    const result = await deps.run({ args: ['-i'], stdin: `${lines.join('\n')}\n` })
    if (result.code !== 0) {
      throw new Error('Could not update the Cursor login.')
    }
    if (!snapshot.refreshToken) {
      await deleteItem(REFRESH)
    }
    if (!snapshot.apiKey) {
      await deleteItem(API_KEY)
    }
  }

  const verify = async (snapshot: CursorLoginSnapshot): Promise<void> => {
    const [accessToken, refreshToken, apiKey] = await Promise.all([
      readItem(ACCESS),
      readItem(REFRESH),
      readItem(API_KEY)
    ])
    if (
      accessToken !== snapshot.accessToken ||
      refreshToken !== snapshot.refreshToken ||
      apiKey !== snapshot.apiKey
    ) {
      throw new Error('Could not update the Cursor login.')
    }
  }

  const restore = async (previous: CursorLoginSnapshot | null): Promise<void> => {
    if (!previous) {
      await deleteItem(ACCESS)
      await deleteItem(REFRESH)
      await deleteItem(API_KEY)
      await deps.writeAuthInfo(null)
      return
    }
    await putItems(previous)
    await verify(previous)
    await deps.writeAuthInfo(previous.authInfo)
  }

  return {
    read: readSnapshot,
    async write(snapshot, expectedAccessToken) {
      const current = await readSnapshot()
      assertExpected(current, expectedAccessToken)
      if (!isSafeCursorSecret(snapshot.accessToken)) {
        throw new Error('Cursor refused a login value that cannot be stored safely.')
      }
      try {
        await putItems(snapshot)
        await verify(snapshot)
        await deps.writeAuthInfo(snapshot.authInfo)
      } catch (error) {
        await restore(current).catch(() => {
          throw new Error(
            'The Cursor login could not be restored. Run cursor-agent login, then try again.'
          )
        })
        if (error instanceof Error && error.message.startsWith('The Cursor login could not')) {
          throw error
        }
        throw new Error('Could not update the Cursor login.')
      }
    },
    async clear(expectedAccessToken) {
      const current = await readSnapshot()
      assertExpected(current, expectedAccessToken)
      await deleteItem(ACCESS)
      await deleteItem(REFRESH)
      await deleteItem(API_KEY)
      await deps.writeAuthInfo(null)
    }
  }
}

export function cursorLoginEmail(snapshot: CursorLoginSnapshot): string | null {
  return cursorAuthText(snapshot.authInfo, 'email')
}

export function cursorLoginDisplayName(snapshot: CursorLoginSnapshot): string | null {
  return cursorAuthText(snapshot.authInfo, 'displayName')
}
