import {
  reorderAccounts,
  retryAfterQuotaFailure,
  selectConsumingAccount
} from '../../shared/cursor-accounts/cursor-consumption'
import { cursorSessionLogin, noteCursorSessionLogin } from './cursor-session-login'
import { cursorLoginSpawnGate } from './cursor-login-selection'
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
  /** Pushes the public account list after an automatic selection. No secrets. */
  onState?: (state: CursorAccountPoolState) => void
}

export type CursorAccountPool = {
  list(): Promise<CursorAccountPoolState>
  refresh(id: string | null): Promise<CursorAccountPoolState>
  reorder(ids: readonly string[]): Promise<CursorAccountPoolState>
  logout(id: string): Promise<CursorAccountPoolState>
  remove(id: string): Promise<CursorAccountPoolState>
  add(): Promise<CursorAccountPoolState>
  prepareLaunch(): Promise<{ key: string; target: string } | undefined>
  onQuotaFailure(sessionId: string, turnKey?: string): Promise<CursorQuotaSwitch>
  clearRetry(sessionId: string): Promise<void>
}

export function createCursorAccountPool(deps: CursorAccountPoolDeps): CursorAccountPool {
  const book = createCursorAccountBook(deps)
  const retried = new Map<string, string>()
  let adding: Promise<CursorAccountPoolState> | null = null
  let tail: Promise<void> = Promise.resolve()
  const unsupported = (): CursorAccountPoolState => UNSUPPORTED_CURSOR_ACCOUNT_POOL
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(
      async () => {
        await cursorLoginSpawnGate()
        return task()
      },
      async () => {
        await cursorLoginSpawnGate()
        return task()
      }
    )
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
        const previousSession = account.session
        const previousHeld = account.quotaHeld
        account.session = null
        account.quotaHeld = false
        await deps.writeVault(vault)
        try {
          await book.install(vault, login, true)
        } catch (error) {
          account.session = previousSession
          account.quotaHeld = previousHeld
          await deps.writeVault(vault)
          return book.viewInstalled(vault, login, error)
        }
        return book.view(vault)
      }),
    remove: (id) =>
      when(async () => {
        const vault = await load()
        const login = await deps.readLogin()
        const loginId = login ? cursorAccountSubject(login.accessToken) : null
        if (loginId !== id) {
          book.absorb(vault, login)
        }
        const index = vault.accounts.findIndex((account) => account.id === id)
        const removed = index === -1 ? undefined : vault.accounts[index]
        vault.accounts = vault.accounts.filter((account) => account.id !== id)
        await deps.writeVault(vault)
        try {
          await book.install(vault, login, true)
        } catch (error) {
          if (removed) {
            vault.accounts.splice(index, 0, removed)
            await deps.writeVault(vault)
          }
          return book.viewInstalled(vault, login, error)
        }
        book.forget(id)
        return book.view(vault)
      }),
    add: () => {
      if (!deps.supported) {
        return Promise.resolve(unsupported())
      }
      if (adding) {
        return adding
      }
      const run = performAdd().finally(() => {
        adding = null
      })
      adding = run
      return run
    },
    prepareLaunch: () =>
      deps.supported
        ? exclusive(async () => {
            try {
              const state = await book.settle(await load(), await deps.readLogin(), true, null)
              if (state.error) {
                const installed = await deps.readLogin()
                const id = installed ? cursorAccountSubject(installed.accessToken) : null
                return id ? { key: id, target: id } : undefined
              }
              return state.consumingId
                ? { key: state.consumingId, target: state.consumingId }
                : undefined
            } catch {
              return undefined
            }
          })
        : Promise.resolve(undefined),
    onQuotaFailure: (sessionId, turnKey) =>
      deps.supported
        ? exclusive(async () => {
            try {
              const vault = await load()
              const login = await deps.readLogin()
              book.absorb(vault, login)
              const turn = turnKey ?? sessionId
              const failedId = cursorSessionLogin(sessionId)
              const decision = retryAfterQuotaFailure(
                book.entries(vault),
                failedId,
                retried.get(sessionId) === turn
              )
              const failed = vault.accounts.find((account) => account.id === failedId)
              if (
                failed &&
                decision.accounts.some((item) => item.id === failedId && item.includedExhausted)
              ) {
                failed.quotaHeld = true
              }
              await deps.writeVault(vault)
              await book.install(vault, login, false)
              if (decision.retry) {
                retried.set(sessionId, turn)
                if (decision.nextId) {
                  noteCursorSessionLogin(sessionId, decision.nextId)
                }
              }
              return { retry: decision.retry, nextId: decision.nextId }
            } catch {
              return { retry: false, nextId: null }
            }
          })
        : Promise.resolve({ retry: false, nextId: null }),
    clearRetry: (sessionId) =>
      exclusive(async () => {
        retried.delete(sessionId)
      })
  }

  async function performAdd(): Promise<CursorAccountPoolState> {
    let before: CursorLoginSnapshot | null
    let revision = 0
    try {
      const snap = await exclusive(async () => {
        const vault = await load()
        const prior = await deps.readLogin()
        book.absorb(vault, prior)
        await deps.writeVault(vault)
        return { prior, revision: book.loginRevision() }
      })
      before = snap.prior
      revision = snap.revision
    } catch (error) {
      return failed(error)
    }
    const rollback = (error: unknown): Promise<CursorAccountPoolState> =>
      exclusive(async () => {
        try {
          if (book.loginRevision() === revision) {
            await book.restore(before)
          }
          return book.view(await load(), cursorAccountError(error))
        } catch (restoreError) {
          return failed(restoreError)
        }
      })
    try {
      await deps.login()
    } catch (error) {
      return rollback(error)
    }
    return exclusive(async () => {
      try {
        const vault = await load()
        const after = await deps.readLogin()
        if (!after) {
          if (book.loginRevision() === revision) {
            await book.restore(before)
          }
          return book.view(vault, 'Cursor sign-in did not finish.')
        }
        book.absorb(vault, after)
        const added = cursorAccountSubject(after.accessToken)
        await book.readUsage(vault, added ? [added] : [])
        await deps.writeVault(vault)
        try {
          await book.install(vault, after, true)
        } catch (error) {
          return await book.viewInstalled(vault, after, error)
        }
        return book.view(vault)
      } catch (error) {
        if (book.loginRevision() === revision) {
          try {
            await book.restore(before)
          } catch (restoreError) {
            return failed(restoreError)
          }
        }
        return failed(error)
      }
    })
  }
}
