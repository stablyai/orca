import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getAntigravityAccountService } from '../../../antigravity/native-account-host'
import {
  resolvePromptFreeLogin,
  type AntigravityUsageLoginToken
} from '../../../antigravity/native-account-usage-reading'
import {
  isSameAntigravityLogin,
  antigravityOAuthGrant
} from '../../../antigravity/native-account-usage-schema'
import {
  profileAccounts,
  selectedRow,
  type ProfileAccounts
} from '../../../antigravity/profiles/antigravity-profile-accounts'
import type { AntigravityAccountUsageRecorder } from './antigravity-account-usage'
import { readManagedLogin } from './antigravity-profile-usage'

type Row = ProfileAccounts['accounts'][number]
const version = (a: Row) => JSON.stringify([a.id, a.subject, a.updatedAt])
export function profileRecorder(
  legacy: AntigravityAccountUsageRecorder
): AntigravityAccountUsageRecorder {
  const cache = new Map<string, ProviderRateLimits>()
  const revisions = new WeakMap<AntigravityUsageLoginToken, string>()
  const list = (state: ProfileAccounts) => {
    const current = new Set(state.accounts.map(version))
    for (const key of cache.keys()) {
      if (!current.has(key)) {
        cache.delete(key)
      }
    }
    return state.accounts.map((a) => ({
      accountId: a.id,
      email: a.email,
      displayName: a.displayName,
      active: a.id === state.selectedAccountId && !a.needsReauth,
      selected: a.id === state.selectedAccountId,
      rateLimits: cache.get(version(a)) ?? null
    }))
  }
  async function login(
    state: ProfileAccounts,
    signal?: AbortSignal
  ): Promise<AntigravityUsageLoginToken | null> {
    const selected = selectedRow(state)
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
    const { login: credential } = await readManagedLogin(state, selected.id)
    return {
      kind: 'credential',
      credential,
      key: version(selected),
      accountId: selected.id,
      email: selected.email,
      oauthGrant: antigravityOAuthGrant(credential)
    }
  }
  function remember(row: Row, limits: ProviderRateLimits) {
    const key = version(row)
    if (limits.status === 'ok' && (cache.get(key)?.updatedAt ?? -Infinity) <= limits.updatedAt) {
      cache.set(key, limits)
    }
  }
  return {
    async readSnapshot(target, signal) {
      if (target.runtime !== 'host') {
        return legacy.readSnapshot(target, signal)
      }
      const state = await profileAccounts().read()
      const before = await login(state, signal)
      if (before) {
        revisions.set(before, state.revision)
      }
      return { accounts: list(state), login: before }
    },
    async finish(target, before, limits, signal) {
      if (target.runtime !== 'host') {
        return legacy.finish(target, before, limits, signal)
      }
      try {
        const store = profileAccounts()
        const state = await store.read()
        const after = await login(state, signal)
        const same =
          before.kind === 'credential'
            ? after?.kind === 'credential' &&
              isSameAntigravityLogin(before.credential, after.credential)
            : after?.kind === 'keychain' &&
              after.fingerprint === before.fingerprint &&
              after.rewrites === before.rewrites
        if (
          !same ||
          signal?.aborted ||
          revisions.get(before) !== state.revision ||
          (await store.read()).revision !== state.revision
        ) {
          return { switched: true, account: null, accounts: list(state) }
        }
        const row = selectedRow(state)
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
      return list(await profileAccounts().read())
    },
    async readInactiveCandidates(target, signal) {
      if (target.runtime !== 'host') {
        return legacy.readInactiveCandidates!(target, signal)
      }
      const state = await profileAccounts().read()
      const selected = selectedRow(state)
      return {
        selectedAccountId: state.selectedAccountId,
        activeAccountId: selected && !selected.needsReauth ? selected.id : null,
        hasActiveLogin: !!selected && !selected.needsReauth,
        accounts: state.accounts
          .filter((a) => !a.needsReauth)
          .map((a) => {
            const storedReading = cache.get(version(a))
            return {
              id: a.id,
              email: a.email,
              credentials: version(a),
              profileRevision: state.revision,
              storedReadingUpdatedAt: storedReading?.updatedAt ?? null,
              storedReading
            }
          })
      }
    },
    async recordInactiveReadings(target, inputs) {
      if (target.runtime !== 'host') {
        return legacy.recordInactiveReadings!(target, inputs)
      }
      const state = await profileAccounts().read()
      const updates: [Row, ProviderRateLimits][] = []
      for (const input of inputs) {
        const row = state.accounts.find((a) => a.id === input.accountId)
        if (
          row &&
          !row.needsReauth &&
          row.id !== state.selectedAccountId &&
          input.profileRevision === state.revision &&
          version(row) === input.originalCredentials &&
          input.limits &&
          (await readManagedLogin(state, row.id).catch(() => null))
        ) {
          updates.push([row, input.limits])
        }
      }
      const current = await profileAccounts().read()
      if (current.revision === state.revision) {
        for (const [row, limits] of updates) {
          remember(row, limits)
        }
      }
      return list(current)
    }
  }
}
