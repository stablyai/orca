import type { CursorLoginSnapshot } from './cursor-credential'

export type CursorStoredAccount = {
  id: string
  email: string | null
  displayName: string | null
  session: CursorLoginSnapshot | null
  quotaHeld: boolean
}

export type CursorStoredVault = {
  version: 1
  accounts: CursorStoredAccount[]
}

export function emptyCursorVault(): CursorStoredVault {
  return { version: 1, accounts: [] }
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  return Object.fromEntries(Object.entries(value))
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

function snapshotOf(value: unknown): CursorLoginSnapshot | null {
  const body = plainRecord(value)
  if (!body) {
    return null
  }
  const accessToken = textOrNull(body.accessToken)
  if (!accessToken) {
    return null
  }
  return {
    accessToken,
    refreshToken: textOrNull(body.refreshToken),
    apiKey: textOrNull(body.apiKey),
    authInfo: plainRecord(body.authInfo)
  }
}

/** Reject a vault this build does not understand instead of rewriting it. */
export function parseCursorVault(raw: string): CursorStoredVault {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Saved Cursor accounts could not be read.')
  }
  const body = plainRecord(parsed)
  if (!body) {
    throw new Error('Saved Cursor accounts could not be read.')
  }
  if (body.version !== 1) {
    throw new Error('Saved Cursor accounts are from a newer Orca.')
  }
  const accounts = body.accounts
  if (!Array.isArray(accounts)) {
    throw new Error('Saved Cursor accounts could not be read.')
  }
  return {
    version: 1,
    accounts: accounts.flatMap((item) => {
      const account = plainRecord(item)
      const id = account ? textOrNull(account.id) : null
      if (!account || !id) {
        return []
      }
      return [
        {
          id,
          email: textOrNull(account.email),
          displayName: textOrNull(account.displayName),
          session: snapshotOf(account.session),
          quotaHeld: account.quotaHeld === true
        }
      ]
    })
  }
}

export function createCursorAccountVault(deps: {
  path: string
  seal: (plain: string) => Promise<string>
  open: (sealed: string) => Promise<string>
  readFile: (path: string) => Promise<string | null>
  writeFile: (path: string, contents: string) => Promise<void>
}): {
  read(): Promise<CursorStoredVault>
  write(vault: CursorStoredVault): Promise<void>
} {
  return {
    async read() {
      const sealed = await deps.readFile(deps.path)
      if (sealed === null || sealed.trim().length === 0) {
        return emptyCursorVault()
      }
      try {
        return parseCursorVault(await deps.open(sealed))
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Saved Cursor accounts')) {
          throw error
        }
        throw new Error('Saved Cursor accounts could not be read.')
      }
    },
    async write(vault) {
      const sealed = await deps.seal(JSON.stringify(vault))
      if (
        sealed.includes(
          vault.accounts.find((account) => account.session)?.session?.accessToken ?? '\0'
        )
      ) {
        throw new Error('Cursor accounts need encryption, which is not available.')
      }
      await deps.writeFile(deps.path, sealed)
    }
  }
}
