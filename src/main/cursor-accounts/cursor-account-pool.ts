import {
  reorderAccounts,
  retryAfterQuotaFailure,
  selectConsumingAccount
} from '../../shared/cursor-accounts/cursor-consumption'
import {
  UNSUPPORTED_CURSOR_ACCOUNT_POOL,
  type CursorAccountPoolState
} from '../../shared/cursor-accounts/cursor-account-pool-state'
import type { CursorUsageInput } from '../../shared/cursor-accounts/cursor-consumption'
import type { CursorLoginSnapshot } from './cursor-credential'
import type { CursorStoredVault } from './cursor-account-vault'
import {
  createCursorAccountBook,
  cursorAccountError,
  cursorAccountSubject
} from './cursor-account-pool-book'

export type CursorQuotaSwitch = { retry: boolean; nextId: string | null }

export type CursorAccountPoolDeps = {
  supported: boolean
  now?: () => number
  readVault: () => Promise<CursorStoredVault>
  writeVault: (vault: CursorStoredVault) => Promise<void>
  readLogin: () => Promise<CursorLoginSnapshot | null>
  writeLogin: (snapshot: CursorLoginSnapshot, expectedAccessToken: string | null) => Promise<void>
  clearLogin: (expectedAccessToken: string | null) => Promise<void>
  fetchUsage: (session: CursorLoginSnapshot) => Promise<CursorUsageInput>
  /** Runs `cursor-agent login` and leaves the new login in the keychain. */
  login: () => Promise<void>
}

export type CursorAccountPool = {
  list(): Promise<CursorAccountPoolState>
  refresh(id: string | null): Promise<CursorAccountPoolState>
  reorder(ids: readonly string[]): Promise<CursorAccountPoolState>
  logout(id: string): Promise<CursorAccountPoolState>
  remove(id: string): Promise<CursorAccountPoolState>
  add(): Promise<CursorAccountPoolState>
  prepareLaunch(): Promise<{ key: string; target: string } | undefined>
  onQuotaFailure(sessionId: string): Promise<CursorQuotaSwitch>
  clearRetry(sessionId: string): Promise<void>
}

export function createCursorAccountPool(deps: CursorAccountPoolDeps): CursorAccountPool {
  const book = createCursorAccountBook(deps)
  let retrySession: string | null = null
  let tail: Promise<void> = Promise.resolve()
  const unsupported = (): CursorAccountPoolState => UNSUPPORTED_CURSOR_ACCOUNT_POOL
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task)
    tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
  const failed = (error: unknown): CursorAccountPoolState => ({
    ...unsupported(),
    supported: true,
    error: cursorAccountError(error)
  })
  const load = async (): Promise<CursorStoredVault> => {
    try {
      return await deps.readVault()
    } catch (error) {
      throw new Error(cursorAccountError(error))
    }
  }
  const when = (task: () => Promise<CursorAccountPoolState>): Promise<CursorAccountPoolState> =>
    deps.supported
      ? exclusive(async () => {
          try {
            return await task()
          } catch (error) {
            return failed(error)
          }
        })
      : Promise.resolve(unsupported())

  return {
    list: () => when(async () => book.settle(await load(), await deps.readLogin(), true, 'all')),
    refresh: (id) =>
      when(async () => book.settle(await load(), await deps.readLogin(), true, id ? [id] : 'all')),
    reorder: (ids) =>
      when(async () => {
        const vault = await load()
        vault.accounts = reorderAccounts(vault.accounts, ids)
        await deps.writeVault(vault)
        return book.settle(vault, await deps.readLogin(), true, null)
      }),
    logout: (id) =>
      when(async () => {
        const vault = await load()
        const login = await deps.readLogin()
        book.absorb(vault, login)
        const account = vault.accounts.find((item) => item.id === id)
        const occupying = login ? cursorAccountSubject(login.accessToken) : null
        const consuming = selectConsumingAccount(book.entries(vault))
        if (!account || (occupying !== id && consuming !== id)) {
          return book.view(vault)
        }
        account.session = null
        account.quotaHeld = false
        await deps.writeVault(vault)
        try {
          await book.install(vault, login, true)
        } catch (error) {
          return book.view(vault, cursorAccountError(error))
        }
        return book.view(vault)
      }),
    remove: (id) =>
      when(async () => {
        const vault = await load()
        const login = await deps.readLogin()
        vault.accounts = vault.accounts.filter((account) => account.id !== id)
        book.forget(id)
        await deps.writeVault(vault)
        try {
          await book.install(vault, login, true)
        } catch (error) {
          return book.view(vault, cursorAccountError(error))
        }
        return book.view(vault)
      }),
    add: () =>
      when(async () => {
        const vault = await load()
        const before = await deps.readLogin()
        book.absorb(vault, before)
        await deps.writeVault(vault)
        try {
          await deps.login()
        } catch (error) {
          await book.restore(before)
          return book.view(vault, cursorAccountError(error))
        }
        const after = await deps.readLogin()
        if (!after) {
          await book.restore(before)
          return book.view(vault, 'Cursor sign-in did not finish.')
        }
        book.absorb(vault, after)
        const added = cursorAccountSubject(after.accessToken)
        await book.readUsage(vault, added ? [added] : [])
        await deps.writeVault(vault)
        try {
          await book.install(vault, after, true)
        } catch (error) {
          return book.view(vault, cursorAccountError(error))
        }
        return book.view(vault)
      }),
    prepareLaunch: () =>
      deps.supported
        ? exclusive(async () => {
            try {
              const state = await book.settle(await load(), await deps.readLogin(), true, null)
              return state.consumingId
                ? { key: state.consumingId, target: state.consumingId }
                : undefined
            } catch {
              return undefined
            }
          })
        : Promise.resolve(undefined),
    onQuotaFailure: (sessionId) =>
      deps.supported
        ? exclusive(async () => {
            try {
              const vault = await load()
              const login = await deps.readLogin()
              book.absorb(vault, login)
              const failedId = selectConsumingAccount(book.entries(vault))
              const decision = retryAfterQuotaFailure(
                book.entries(vault),
                failedId,
                retrySession === sessionId
              )
              for (const account of vault.accounts) {
                if (decision.accounts.find((item) => item.id === account.id)?.includedExhausted) {
                  account.quotaHeld = true
                }
              }
              retrySession = decision.retry ? sessionId : null
              await deps.writeVault(vault)
              await book.install(vault, login, false)
              return { retry: decision.retry, nextId: decision.nextId }
            } catch {
              return { retry: false, nextId: null }
            }
          })
        : Promise.resolve({ retry: false, nextId: null }),
    clearRetry: (sessionId) =>
      exclusive(async () => {
        if (retrySession === sessionId) {
          retrySession = null
        }
      })
  }
}
