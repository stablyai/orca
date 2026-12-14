import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ManagedDataAccountsState } from '../../shared/agent-accounts/managed-account-types'
import type { OpenCodeCapturedCredential } from './credential-capture'
import * as oc from './opencode-shared-store'

const ownedIds = (s: ManagedDataAccountsState, skip?: string) =>
  s.accounts.filter((a) => a.id !== skip).flatMap((a) => a.credentialIds ?? [])

export class OpenCodeSharedStore {
  private shared = 0
  private readonly legacy = new Map<string, number>()
  private startupError: string | null = null

  constructor(private readonly host: oc.OpenCodeSharedStoreHost) {}

  private isLegacyLive = (id: string) => (this.legacy.get(id.toLowerCase()) ?? 0) > 0

  private async activate(
    dbPath: string,
    integrations: readonly string[],
    credentialIds: readonly string[],
    next?: ManagedDataAccountsState
  ) {
    const reg = next ? this.host.prepareRegistryWrite(next) : undefined
    await this.host.runOp({
      op: 'activate',
      dbPath,
      integrations,
      credentialIds,
      registryWrite: reg?.registryWrite
    })
    return reg ? this.host.publish(reg.checked) : null
  }

  private async enroll(
    rows: readonly OpenCodeCapturedCredential[],
    owned: readonly string[],
    next?: ManagedDataAccountsState,
    sourceDataHome?: string
  ): Promise<ManagedDataAccountsState | null> {
    const { root, runOp } = this.host
    const dbPath = oc.sharedOpenCodeDatabasePath(root)
    if (!(await oc.pathExistsAsync(dbPath))) {
      try {
        if (sourceDataHome && next) {
          const dataHome = oc.sharedOpenCodeDataHome(root)
          await mkdir(join(dataHome, 'opencode'), { recursive: true, mode: 0o700 })
          await mkdir(join(oc.sharedOpenCodeDirectory(root), 'state'), {
            recursive: true,
            mode: 0o700
          })
          await oc.assertOwnedAccountPathAsync(root, dataHome)
          await runOp({ op: 'snapshot', sourceDataHome, destinationDataHome: dataHome })
          return this.host.persist(next)
        }
        await oc.bootstrapSharedOpenCodeFromImport(root, rows)
        return await this.activate(
          dbPath,
          rows.map((r) => r.integrationId),
          rows.map((r) => r.id),
          next
        )
      } catch (error) {
        await oc.removeSharedDbFiles(dbPath)
        throw error
      }
    }
    await oc.assertOwnedAccountPathAsync(root, dbPath)
    const reg = next ? this.host.prepareRegistryWrite(next) : undefined
    await runOp({ op: 'import', dbPath, rows, ownedIds: owned, registryWrite: reg?.registryWrite })
    return reg ? this.host.publish(reg.checked) : null
  }

  async add(
    state: ManagedDataAccountsState,
    id: string,
    label: string,
    sourceDataHome: string
  ): Promise<ManagedDataAccountsState | null> {
    const rows = await this.host.runOp({
      op: 'readLegacy',
      legacyDbPath: join(sourceDataHome, 'opencode', 'opencode.db'),
      allowConversations: false
    })
    const integrations = rows?.map((r) => r.integrationId) ?? []
    if (!rows || !oc.compatibleWithSharedOpenCodePool(state, integrations)) {
      return null
    }
    const next: ManagedDataAccountsState = {
      accounts: [
        ...state.accounts,
        { id, label, integrations, credentialIds: rows.map((r) => r.id), createdAt: Date.now() }
      ],
      activeAccountId: id
    }
    const res = await this.enroll(rows, ownedIds(state), next, sourceDataHome)
    this.startupError = null
    return res
  }

  async selectOrEnroll(
    state: ManagedDataAccountsState,
    accountId: string,
    selecting: boolean
  ): Promise<ManagedDataAccountsState> {
    const target = state.accounts.find((a) => a.id === accountId)
    if (!target) {
      throw new Error('Managed account not found.')
    }
    const { root, runOp } = this.host
    const dbPath = oc.sharedOpenCodeDatabasePath(root)
    const legacyDb = oc.legacyOpenCodeDatabasePath(root, target.id)
    if (oc.isSharedOpenCodeAccount(target)) {
      if (this.isLegacyLive(target.id)) {
        throw new Error(
          'Cannot switch shared OpenCode to an account with a running legacy session.'
        )
      }
      if (!(await oc.pathExistsAsync(dbPath))) {
        throw new Error('Shared OpenCode credential database is missing.')
      }
      await oc.assertOwnedAccountPathAsync(root, dbPath)
      await oc.reconcileLegacyAndSharedCredentials(
        this.host,
        target.id,
        target.integrations,
        target.credentialIds
      )
      const next = selecting ? { ...state, activeAccountId: target.id } : undefined
      const res =
        (await this.activate(dbPath, target.integrations, target.credentialIds, next)) ?? state
      if (selecting) {
        this.startupError = null
      }
      return res
    }
    const fallback = () =>
      selecting ? this.host.persist({ ...state, activeAccountId: target.id }) : state
    if (
      !(await oc.pathExistsAsync(legacyDb)) ||
      !oc.compatibleWithSharedOpenCodePool(state, target.integrations)
    ) {
      return fallback()
    }
    let rows: OpenCodeCapturedCredential[] | null
    try {
      await oc.assertOwnedAccountPathAsync(root, legacyDb)
      rows = await runOp({ op: 'readLegacy', legacyDbPath: legacyDb })
    } catch {
      return fallback()
    }
    const [ints, ids] = [rows?.map((r) => r.integrationId) ?? [], rows?.map((r) => r.id) ?? []]
    if (!rows || !oc.compatibleWithSharedOpenCodePool(state, ints)) {
      return fallback()
    }
    if (this.isLegacyLive(target.id)) {
      throw new Error('Cannot switch shared OpenCode to an account with a running legacy session.')
    }
    const enrolled: ManagedDataAccountsState = {
      accounts: state.accounts.map((a) =>
        a.id === target.id ? { ...a, integrations: ints, credentialIds: ids } : a
      ),
      activeAccountId: selecting ? target.id : state.activeAccountId
    }
    try {
      const res = (await this.enroll(rows, ownedIds(state, target.id), enrolled)) ?? enrolled
      if (selecting) {
        this.startupError = null
      }
      return res
    } catch (error) {
      if (await oc.pathExistsAsync(dbPath)) {
        throw error
      }
      return fallback()
    }
  }

  async onStartup(state: ManagedDataAccountsState): Promise<void> {
    const active = state.accounts.find((a) => a.id === state.activeAccountId)
    if (!oc.isSharedOpenCodeAccount(active)) {
      this.startupError = null
      return
    }
    const { root, runOp } = this.host
    const dbPath = oc.sharedOpenCodeDatabasePath(root)
    try {
      if (await oc.pathExistsAsync(dbPath)) {
        await oc.assertOwnedAccountPathAsync(root, dbPath)
        await this.activate(dbPath, active.integrations, active.credentialIds)
        this.startupError = null
        return
      }
    } catch {
      // Recover interrupted enrollment from owned legacy DB below.
    }
    try {
      const legacyDb = oc.legacyOpenCodeDatabasePath(root, active.id)
      if (!(await oc.pathExistsAsync(legacyDb))) {
        this.startupError = 'Shared OpenCode credentials for the active account are missing.'
        return
      }
      await oc.assertOwnedAccountPathAsync(root, legacyDb)
      const rows = await runOp({ op: 'readLegacy', legacyDbPath: legacyDb })
      const rowIds = new Set(rows?.map((r) => r.id))
      if (!rows || !active.credentialIds.every((id) => rowIds.has(id))) {
        this.startupError =
          'Shared OpenCode credentials for the active account could not be recovered.'
        return
      }
      await this.enroll(rows, ownedIds(state, active.id))
      this.startupError = null
    } catch (error) {
      this.startupError = error instanceof Error ? error.message : String(error)
    }
  }

  async ensureReady(state: ManagedDataAccountsState): Promise<ManagedDataAccountsState> {
    if (this.startupError) {
      throw new Error(this.startupError)
    }
    return state.activeAccountId ? this.selectOrEnroll(state, state.activeAccountId, false) : state
  }

  async reserve(
    mode: 'shared' | 'legacy',
    accountId: string | undefined,
    listState: () => ManagedDataAccountsState
  ): Promise<() => void> {
    let done = false
    if (mode === 'shared') {
      const state = await this.ensureReady(listState())
      if (state.activeAccountId && this.isLegacyLive(state.activeAccountId)) {
        throw new Error(
          'Cannot launch shared OpenCode while a legacy session for the active account is running.'
        )
      }
      this.shared += 1
      return () => {
        if (!done) {
          done = true
          this.shared = Math.max(0, this.shared - 1)
        }
      }
    }
    const state = listState()
    const target = state.accounts.find((a) => a.id.toLowerCase() === accountId?.toLowerCase())
    if (!target) {
      throw new Error('Managed account not found.')
    }
    const key = target.id.toLowerCase()
    if (this.shared > 0 && state.activeAccountId?.toLowerCase() === key) {
      throw new Error(
        'Cannot launch a legacy OpenCode session while shared OpenCode is active on this account.'
      )
    }
    if (oc.isSharedOpenCodeAccount(target)) {
      await oc.reconcileLegacyAndSharedCredentials(
        this.host,
        target.id,
        target.integrations,
        target.credentialIds
      )
    }
    this.legacy.set(key, (this.legacy.get(key) ?? 0) + 1)
    return () => {
      if (!done) {
        done = true
        const left = (this.legacy.get(key) ?? 1) - 1
        if (left > 0) {
          this.legacy.set(key, left)
        } else {
          this.legacy.delete(key)
        }
      }
    }
  }
}
