import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { readdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { removeHostTree } from '../filesystem/host-tree-removal'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import { writeSecureFile } from '../../shared/secure-storage/secure-file'
import { runOpenCodeSharedStoreInWorker } from '../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import {
  deleteSharedOpenCodeCredentials,
  pathExistsAsync,
  type OpenCodeSharedStoreRunner
} from './opencode-shared-store'

export class ManagedDataAccountProfileRemoval {
  constructor(
    private readonly root: string,
    private readonly assertOwned: (path: string) => void,
    private readonly parseState: (contents: string) => ManagedDataAccountsState,
    private readonly removeDirectory: (directory: string) => void | Promise<void> = removeHostTree,
    private readonly runSharedStoreOp: OpenCodeSharedStoreRunner = runOpenCodeSharedStoreInWorker
  ) {}

  private deleteCreds(
    provider: ManagedDataAccountProvider,
    ids: readonly string[] | undefined,
    state: ManagedDataAccountsState
  ) {
    return deleteSharedOpenCodeCredentials(this.root, provider, ids, state, this.runSharedStoreOp)
  }

  async remove(
    provider: ManagedDataAccountProvider,
    accountId: string,
    state: ManagedDataAccountsState,
    publish: (state: ManagedDataAccountsState) => ManagedDataAccountsState,
    changed: () => void
  ): Promise<ManagedDataAccountsState> {
    if (!z.uuid().safeParse(accountId).success) {
      throw new Error('Managed account not found.')
    }
    const pathId = accountId.toLowerCase()
    const directory = join(this.root, provider, pathId)
    const pendingDirectory = join(this.root, provider, '.pending-delete', pathId)
    const metadataPath = join(this.root, provider, 'accounts.json')
    const rollbackPath = `${metadataPath}.${pathId}.rollback`
    const target = state.accounts.find((account) => account.id === accountId)
    if (!target) {
      if (state.accounts.some((account) => account.id.toLowerCase() === accountId.toLowerCase())) {
        throw new Error('Managed account not found.')
      }
      const backedUp = this.readRemovalBackup(rollbackPath, accountId)
      if (existsSync(directory)) {
        if (!backedUp) {
          throw new Error('Managed account not found.')
        }
        await this.deleteCreds(provider, backedUp.credentialIds, state)
        this.quarantine(directory, pendingDirectory)
        changed()
      } else if (backedUp) {
        await this.deleteCreds(provider, backedUp.credentialIds, state)
      } else if (!existsSync(pendingDirectory)) {
        throw new Error('Managed account not found.')
      }
      this.discardBackup(rollbackPath)
      await this.cleanup(pendingDirectory)
      return state
    }
    if (existsSync(rollbackPath)) {
      this.assertOwned(rollbackPath)
    }
    if (!writeSecureFile(rollbackPath, readFileSync(metadataPath, 'utf8'), { durable: true })) {
      rmSync(rollbackPath, { force: true })
      throw new Error('Could not restrict account metadata backup permissions.')
    }
    let next: ManagedDataAccountsState
    let quarantined = false
    try {
      next = publish({
        accounts: state.accounts.filter((account) => account.id !== accountId),
        activeAccountId: state.activeAccountId === accountId ? null : state.activeAccountId
      })
      if (await pathExistsAsync(directory)) {
        this.quarantine(directory, pendingDirectory)
        quarantined = true
      }
      await this.deleteCreds(provider, target.credentialIds, next)
    } catch (error) {
      if (
        quarantined &&
        (await pathExistsAsync(pendingDirectory)) &&
        !(await pathExistsAsync(directory))
      ) {
        try {
          await rename(pendingDirectory, directory)
        } catch {
          // Best-effort restore of quarantined legacy directory.
        }
      }
      try {
        renameSync(rollbackPath, metadataPath)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          'Account removal failed and its private metadata backup could not be restored; retry removal to recover.',
          { cause: error }
        )
      }
      throw error
    }
    this.discardBackup(rollbackPath)
    changed()
    // Partial filesystem cleanup cannot safely roll back a committed registry removal.
    await this.cleanup(pendingDirectory)
    return next
  }

  private quarantine(directory: string, pendingDirectory: string): void {
    if (!existsSync(directory)) {
      return
    }
    this.assertOwned(dirname(directory))
    this.assertOwned(directory)
    if (existsSync(pendingDirectory)) {
      throw new Error('Account already has a pending removal directory.')
    }
    const pendingRoot = dirname(pendingDirectory)
    mkdirSync(pendingRoot, { recursive: true, mode: 0o700 })
    this.assertOwned(pendingRoot)
    renameSync(directory, pendingDirectory)
  }

  private readRemovalBackup(rollbackPath: string, accountId: string) {
    if (!existsSync(rollbackPath)) {
      return undefined
    }
    this.assertOwned(dirname(rollbackPath))
    this.assertOwned(rollbackPath)
    if (!lstatSync(rollbackPath).isFile()) {
      return undefined
    }
    try {
      return this.parseState(readFileSync(rollbackPath, 'utf8')).accounts.find(
        (account) => account.id.toLowerCase() === accountId.toLowerCase()
      )
    } catch {
      return undefined
    }
  }

  private async retryBackups(
    provider: ManagedDataAccountProvider,
    providerRoot: string,
    registered: Set<string>,
    state: ManagedDataAccountsState
  ): Promise<void> {
    const entries = await readdir(providerRoot, { withFileTypes: true })
    for (const entry of entries) {
      const accountId = /^accounts\.json\.(.+)\.rollback$/.exec(entry.name)?.[1]
      if (
        !entry.isFile() ||
        !accountId ||
        !z.uuid().safeParse(accountId).success ||
        registered.has(accountId.toLowerCase())
      ) {
        continue
      }
      const rollbackPath = join(providerRoot, entry.name)
      try {
        const backedUp = this.readRemovalBackup(rollbackPath, accountId)
        if (!backedUp) {
          continue
        }
        await this.deleteCreds(provider, backedUp.credentialIds, state)
        const pendingDirectory = join(providerRoot, '.pending-delete', accountId)
        this.quarantine(join(providerRoot, accountId), pendingDirectory)
        this.discardBackup(rollbackPath)
      } catch {
        console.warn('[managed-data-accounts] Could not recover interrupted account removal.')
      }
    }
  }

  private discardBackup(rollbackPath: string): void {
    try {
      rmSync(rollbackPath, { force: true })
    } catch {
      console.warn('[managed-data-accounts] Could not remove account metadata backup.')
    }
  }

  private async cleanup(directory: string): Promise<void> {
    if (!existsSync(directory)) {
      return
    }
    try {
      this.assertOwned(dirname(directory))
      this.assertOwned(directory)
      await this.removeDirectory(directory)
    } catch {
      console.warn(
        '[managed-data-accounts] Account removed; private directory cleanup is deferred.'
      )
    }
  }

  async retry(
    provider: ManagedDataAccountProvider,
    registered: Set<string>,
    state: ManagedDataAccountsState = { accounts: [], activeAccountId: null }
  ): Promise<void> {
    const providerRoot = join(this.root, provider)
    if (!existsSync(providerRoot)) {
      return
    }
    try {
      this.assertOwned(providerRoot)
      // UUID case variants can identify the same directory.
      const registeredIds = new Set([...registered].map((id) => id.toLowerCase()))
      await this.retryBackups(provider, providerRoot, registeredIds, state)
      const pendingRoot = join(providerRoot, '.pending-delete')
      if (!existsSync(pendingRoot)) {
        return
      }
      this.assertOwned(pendingRoot)
      const entries = await readdir(pendingRoot, { withFileTypes: true })
      for (const entry of entries) {
        if (
          !entry.isDirectory() ||
          !z.uuid().safeParse(entry.name).success ||
          registeredIds.has(entry.name.toLowerCase())
        ) {
          continue
        }
        await this.cleanup(join(pendingRoot, entry.name))
        if (!existsSync(join(providerRoot, entry.name))) {
          this.discardBackup(join(providerRoot, `accounts.json.${entry.name}.rollback`))
        }
      }
    } catch {
      console.warn('[managed-data-accounts] Could not retry private account directory cleanup.')
    }
  }
}
