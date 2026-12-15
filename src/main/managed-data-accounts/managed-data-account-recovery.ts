import type { ManagedDataAccountProfileRemoval } from './profile-removal'
import { lstat, readFile, realpath, readdir } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { managedDataAccountStateSchema } from './managed-data-account-state'

export type RecoveryChoice = (state: ManagedDataAccountsState) => string | undefined

async function assertOwned(root: string, path: string): Promise<void> {
  if (
    (await lstat(root)).isSymbolicLink() ||
    (await lstat(path)).isSymbolicLink() ||
    !(await realpath(path)).startsWith((await realpath(root)) + sep)
  ) {
    throw new Error('Managed account path is outside Orca account storage.')
  }
}

export async function readManagedRoster(
  root: string,
  provider: ManagedDataAccountProvider
): Promise<ManagedDataAccountsState> {
  const path = join(root, provider, 'accounts.json')
  try {
    await assertOwned(root, path)
    return managedDataAccountStateSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { accounts: [], activeAccountId: null }
    }
    throw error
  }
}

export class ManagedDataAccountMutations {
  private pending: Promise<unknown> = Promise.resolve()
  private openCodeAdmitted = 0
  private openCodeSettled = 0
  private readonly pendingSignIns = new Map<string, { signedOutAt?: number }>()

  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.pending.then(operation)
    this.pending = next.catch(() => {})
    return next
  }

  updateSignIn<T>(
    provider: ManagedDataAccountProvider,
    id: string,
    signedOutAt: number | undefined,
    operation: () => Promise<T>
  ): Promise<T> {
    if (provider !== 'opencode') {
      return this.enqueue(operation)
    }
    const key = id.toLowerCase()
    const update = { signedOutAt }
    this.pendingSignIns.set(key, update)
    return this.enqueue(async () => {
      try {
        return await operation()
      } finally {
        if (this.pendingSignIns.get(key) === update) {
          this.pendingSignIns.delete(key)
        }
      }
    })
  }

  changeSelection<T>(
    provider: ManagedDataAccountProvider,
    operation: () => Promise<T>
  ): Promise<T> {
    if (provider !== 'opencode') {
      return this.enqueue(operation)
    }
    const revision = ++this.openCodeAdmitted
    return this.enqueue(async () => {
      try {
        return await operation()
      } finally {
        this.openCodeSettled = revision
      }
    })
  }

  recoverOpenCode(
    root: string,
    choose: RecoveryChoice,
    notify: (next: ManagedDataAccountsState) => void
  ): Promise<void> {
    // A pick already queued at expiry and one admitted during the write both supersede recovery.
    const revision = this.openCodeSettled
    const current = () => revision === this.openCodeAdmitted
    return this.enqueue(async () => {
      if (current()) {
        await recoverOpenCodeSelection(
          root,
          (state) => {
            if (!current()) {
              return undefined
            }
            if (!this.pendingSignIns.size) {
              return choose(state)
            }
            // Recheck queued sign-outs without publishing metadata ahead of its own write.
            const accounts = state.accounts.map((account) => {
              const update = this.pendingSignIns.get(account.id.toLowerCase())
              return update?.signedOutAt === undefined ? account : { ...account, ...update }
            })
            return choose({ ...state, accounts })
          },
          notify
        )
      }
    })
  }
}

async function recoverOpenCodeSelection(
  root: string,
  choose: RecoveryChoice,
  notify: (next: ManagedDataAccountsState) => void
): Promise<void> {
  const state = await readManagedRoster(root, 'opencode')
  const id = choose(state)
  if (!id || !state.accounts.some((a) => a.id === id)) {
    return
  }
  const path = join(root, 'opencode', 'accounts.json')
  const next = { ...state, activeAccountId: id }
  const published = await stageCredentialFile(path, JSON.stringify(next), {
    durable: true,
    createDirectory: true,
    requirePrivateWindowsFile: true,
    shouldPublish: async () => {
      await assertOwned(root, path)
      await assertOwned(root, join(root, 'opencode', id.toLowerCase()))
      return choose(state) === id
    }
  })
  if (published) {
    notify(next)
  }
}

// Lazy service creation can coincide with a cooldown deadline. Only interrupted removals need cleanup.
export async function retryPendingRemovals(
  root: string,
  removal: ManagedDataAccountProfileRemoval
): Promise<void> {
  for (const provider of ['opencode', 'devin'] as const) {
    try {
      const directory = join(root, provider)
      await assertOwned(root, directory)
      const entries = await readdir(directory)
      if (entries.some((name) => name === '.pending-delete' || name.endsWith('.rollback'))) {
        const state = await readManagedRoster(root, provider)
        await removal.retry(provider, new Set(state.accounts.map((account) => account.id)))
      }
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.warn(
          '[managed-data-accounts] Could not read accounts for private directory cleanup.'
        )
      }
    }
  }
}
