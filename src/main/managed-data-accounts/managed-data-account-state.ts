import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'
import { z } from 'zod'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'

export type ManagedDataImportHost = {
  root: string
  assertOwned: (path: string) => void
  persist: (
    provider: ManagedDataAccountProvider,
    state: ManagedDataAccountsState
  ) => ManagedDataAccountsState
}

export function isPendingManagedDataAccount(
  account: Pick<ManagedDataAccountsState['accounts'][number], 'integrations' | 'signedOutAt'>
): boolean {
  return account.integrations.length === 0 && typeof account.signedOutAt === 'number'
}

export function assertManagedDataPathOwned(root: string, path: string): void {
  if (
    lstatSync(root).isSymbolicLink() ||
    lstatSync(path).isSymbolicLink() ||
    !realpathSync(path).startsWith(realpathSync(root) + sep)
  ) {
    throw new Error('Managed account path is outside Orca account storage.')
  }
}

export function readManagedDataState(root: string, path: string): ManagedDataAccountsState {
  assertManagedDataPathOwned(root, path)
  return managedDataAccountStateSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
}

export function writeManagedDataState(
  root: string,
  provider: ManagedDataAccountProvider,
  state: ManagedDataAccountsState
): ManagedDataAccountsState {
  const checked = managedDataAccountStateSchema.parse(state)
  const path = join(root, provider, 'accounts.json')
  if (existsSync(path)) {
    assertManagedDataPathOwned(root, path)
  }
  if (!writeSecureFile(path, JSON.stringify(checked), { durable: true })) {
    throw new Error('Could not restrict account metadata permissions.')
  }
  return checked
}

/** `accounts.json` for one provider; `signedOutAt` is set only after Orca saw a sign-in fail. */
export const managedDataAccountStateSchema = lazyZodSchema(() =>
  z.object({
    accounts: z
      .array(
        z.object({
          id: z.uuid(),
          label: z.string().min(1).max(120),
          integrations: z.array(z.string()).max(64),
          createdAt: z.number(),
          signedOutAt: z.number().optional()
        })
      )
      .max(64),
    activeAccountId: z.uuid().nullable()
  })
)
