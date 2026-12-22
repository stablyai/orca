import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getAntigravityAccountService } from '../../../antigravity/native-account-host'
import {
  resolvePromptFreeLogin,
  type AntigravityUsageLoginToken as Login
} from '../../../antigravity/native-account-usage-reading'
import * as schema from '../../../antigravity/native-account-usage-schema'
import * as profiles from '../../../antigravity/profiles/antigravity-profile-accounts'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import type { AntigravityAccountUsageRecorder as Recorder } from './antigravity-account-usage'

type Row = profiles.ProfileAccounts['accounts'][number]
const version = (a: Row) => JSON.stringify([getProfileUserDataPath(), a.id, a.subject, a.updatedAt])
const attempts = new Map<string, number>()
export function recordProfileAttempt(row: Row) {
  const key = version(row)
  attempts.delete(key)
  attempts.set(key, Date.now())
  if (attempts.size > 2048) {
    attempts.delete(attempts.keys().next().value!)
  }
}
const cache = new Map<string, ProviderRateLimits>()
let revision: string | undefined
const host = { runtime: 'host', wslDistro: null } as const
export function profileReading(row: Row) {
  const saved = schema.storedAntigravityReading(row, host)
  const latest = cache.get(version(row))
  return saved && (!latest || saved.updatedAt > latest.updatedAt) ? saved : latest
}
export function profileRecorder(legacy: Recorder): Recorder {
  const read = async () => {
    const state = await profiles.profileAccounts().read()
    if (revision !== state.revision) {
      const live = new Set(state.accounts.map(version))
      cache.forEach((_, key) => !live.has(key) && cache.delete(key))
      revision = state.revision
    }
    return state
  }
  const revisions = new WeakMap<Login, string>()
  const list = (state: profiles.ProfileAccounts) => {
    return state.accounts.map((a) => ({
      accountId: a.id,
      email: a.email,
      displayName: a.displayName,
      active: a.id === state.selectedAccountId && !a.needsReauth,
      selected: a.id === state.selectedAccountId,
      ...(a.needsReauth ? { needsReauth: true } : {}),
      rateLimits: profileReading(a) ?? null
    }))
  }
  async function login(
    state: profiles.ProfileAccounts,
    signal?: AbortSignal
  ): Promise<Login | null> {
    const selected = profiles.selectedRow(state)
    if (!selected) {
      const service = await getAntigravityAccountService({ runtime: 'host' })
      const snapshot = await service.runPromptFreeUsageOp(
        (deps) =>
          resolvePromptFreeLogin(deps, { accounts: [], selectedAccountId: null }, false, signal),
        'parallel',
        signal
      )
      return snapshot?.login ?? null
    }
    if (selected.needsReauth) {
      return null
    }
    const { id: accountId, email } = selected
    const { login: credential } = await profiles.readManagedLogin(state, accountId)
    return {
      kind: 'credential',
      credential,
      key: version(selected),
      accountId,
      email,
      oauthGrant: schema.antigravityOAuthGrant(credential)
    }
  }
  function remember(row: Row, limits: ProviderRateLimits) {
    const key = version(row)
    if (limits.status === 'ok' && (cache.get(key)?.updatedAt ?? -Infinity) <= limits.updatedAt) {
      cache.set(key, limits)
    }
  }
  return {
    async readAccountListSnapshot(target, signal) {
      if (target.runtime !== 'host') {
        return legacy.readAccountListSnapshot
          ? legacy.readAccountListSnapshot(target, signal)
          : (await legacy.readSnapshot(target, signal)).accounts
      }
      return list(await read())
    },
    async readSnapshot(target, signal) {
      if (target.runtime !== 'host') {
        return legacy.readSnapshot(target, signal)
      }
      const state = await read()
      const before = await login(state, signal)
      if (before) {
        revisions.set(before, state.revision)
      }
      return { accounts: list(await read()), login: before }
    },
    async finish(target, before, limits, signal) {
      if (target.runtime !== 'host') {
        return legacy.finish(target, before, limits, signal)
      }
      try {
        const state = await read()
        const after = await login(state, signal)
        const same =
          before.kind === 'credential'
            ? after?.kind === 'credential' &&
              (state.selectedAccountId
                ? before.accountId === state.selectedAccountId &&
                  after.accountId === before.accountId
                : schema.isSameAntigravityLogin(before.credential, after.credential))
            : after?.kind === 'keychain' &&
              after.fingerprint === before.fingerprint &&
              after.rewrites === before.rewrites
        const current = await read()
        if (
          !same ||
          signal?.aborted ||
          revisions.get(before) !== state.revision ||
          current.revision !== state.revision
        ) {
          return { switched: true, account: null, accounts: list(current) }
        }
        const row = profiles.selectedRow(state)
        if (row) {
          remember(row, limits)
        }
        return {
          switched: false,
          account: { id: before.accountId, email: before.email },
          accounts: list(state)
        }
      } catch {
        return { switched: true, account: null, accounts: [] }
      }
    },
    async seedCachedUsage(target, id, limits) {
      if (target.runtime !== 'host') {
        return legacy.seedCachedUsage(target, id, limits)
      }
      return list(await read())
    },
    async readInactiveCandidates(target, signal) {
      if (target.runtime !== 'host') {
        return legacy.readInactiveCandidates!(target, signal)
      }
      const state = await read()
      const selected = profiles.selectedRow(state)
      return {
        selectedAccountId: state.selectedAccountId,
        activeAccountId: selected && !selected.needsReauth ? selected.id : null,
        hasActiveLogin: !!selected && !selected.needsReauth,
        accounts: state.accounts
          .filter((a) => !a.needsReauth)
          .map((a) => {
            const credentials = version(a)
            const storedReading = profileReading(a)
            return {
              id: a.id,
              email: a.email,
              credentials,
              profileRevision: state.revision,
              authMethod: a.authMethod,
              storedReadingUpdatedAt: attempts.get(credentials) ?? storedReading?.updatedAt ?? null,
              storedReading
            }
          })
      }
    },
    async recordInactiveReadings(target, inputs, isCancelled) {
      if (target.runtime !== 'host') {
        return legacy.recordInactiveReadings!(target, inputs)
      }
      const state = await read()
      const updates = new Map<string, ProviderRateLimits>()
      for (const input of inputs) {
        const row = state.byId.get(input.accountId)
        if (
          row &&
          !row.needsReauth &&
          row.id !== state.selectedAccountId &&
          input.profileRevision === state.revision &&
          version(row) === input.originalCredentials &&
          input.limits?.status === 'ok' &&
          input.limits.updatedAt >
            (updates.get(row.id)?.updatedAt ?? profileReading(row)?.updatedAt ?? -Infinity) &&
          (await profiles.readManagedLogin(state, row.id).catch(() => null))
        ) {
          updates.set(row.id, input.limits)
        }
      }
      if (!updates.size || isCancelled?.()) {
        return list(await read())
      }
      const current = await profiles.profileAccounts().saveUsage((latest) => {
        if (latest.revision !== state.revision || isCancelled?.()) {
          return
        }
        let changed = false
        const accounts = latest.accounts.map((row) => {
          const limits = updates.get(row.id)
          if (!limits || (profileReading(row)?.updatedAt ?? -Infinity) >= limits.updatedAt) {
            return row
          }
          changed = true
          const usage = schema.withStoredAntigravityReading(row, host, limits, 'verified-profile')
          return { ...row, usage, signedOutAt: undefined }
        })
        return changed ? accounts : undefined
      })
      for (const row of current.accounts) {
        const limits = updates.get(row.id)
        if (limits && schema.storedAntigravityReading(row, host)?.updatedAt === limits.updatedAt) {
          remember(row, limits)
        }
      }
      return list(current)
    }
  }
}
