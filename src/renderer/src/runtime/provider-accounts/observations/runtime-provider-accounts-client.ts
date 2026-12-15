import type * as accounts from '../../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as usageUpdates from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { translate } from '@/i18n/i18n'

// Mirrors OrcaRuntime.getAccountsSnapshot() / the accounts.subscribe payload.
export type ProviderAccountsSnapshot = {
  claude: accounts.ClaudeRateLimitAccountsState
  codex: accounts.CodexRateLimitAccountsState
  rateLimits: RateLimitState | null
  // Partial local failures substitute empty state; that half is not an authoritative roster.
  failedProviders?: ('claude' | 'codex')[]
}

type ProviderAccountsSubscriptionMessage = {
  type: 'ready' | 'snapshot' | 'end'
  snapshot?: ProviderAccountsSnapshot
}

const REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS = 15_000
// Selection applies before slow usage refreshes; allow time so broken auth does not report an already-applied switch as failed.
export const REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS = 30_000
const mutationOptions = { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
const pendingProviderAccountsSnapshots = new Map<string, Promise<ProviderAccountsSnapshot>>()

export function getProviderAccountsOwnerKey(target: RuntimeClientTarget): string {
  // Prefix target kinds because user-chosen remote IDs such as local can collide with desktop pending reads.
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

export type ProviderAccountsWatcher = {
  close: () => void
}

export function emptyClaudeAccountsState(): accounts.ClaudeRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

export function emptyCodexAccountsState(): accounts.CodexRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

function providerAccountsLoadError(provider: 'Claude' | 'Codex', cause: unknown): Error {
  const message = String((cause as Error)?.message ?? cause)
  return new Error(`Could not load ${provider} accounts: ${message}`)
}

// Local services use one-shot reads/refetch after mutations. Remote accounts.subscribe supplies immediate snapshot and later usage; avoid accounts.list, which can block minutes behind broken-auth usage refresh.
export function watchProviderAccounts(
  target: RuntimeClientTarget,
  handlers: {
    onSnapshot: (snapshot: ProviderAccountsSnapshot) => void
    onError: (error: unknown) => void
    /** Remote only: the stream ended after its first snapshot, so later usage is unverifiable. */
    onClosedAfterSnapshot?: () => void
  }
): ProviderAccountsWatcher {
  if (target.kind === 'local') {
    let closed = false
    void Promise.allSettled([
      window.api.claudeAccounts.list(),
      window.api.codexAccounts.list()
    ]).then(([claudeResult, codexResult]) => {
      if (closed) {
        return
      }

      const claudeError =
        claudeResult.status === 'rejected'
          ? providerAccountsLoadError('Claude', claudeResult.reason)
          : null
      const codexError =
        codexResult.status === 'rejected'
          ? providerAccountsLoadError('Codex', codexResult.reason)
          : null
      if (claudeError && codexError) {
        const errors = [claudeError, codexError]
        handlers.onError(new AggregateError(errors, errors.map((error) => error.message).join(' ')))
        return
      }

      const failedProviders: ('claude' | 'codex')[] = []
      if (claudeError) {
        failedProviders.push('claude')
      }
      if (codexError) {
        failedProviders.push('codex')
      }
      handlers.onSnapshot({
        claude:
          claudeResult.status === 'fulfilled' ? claudeResult.value : emptyClaudeAccountsState(),
        codex: codexResult.status === 'fulfilled' ? codexResult.value : emptyCodexAccountsState(),
        rateLimits: null,
        ...(failedProviders.length > 0 ? { failedProviders } : {})
      })
      // Publish healthy provider before failure, then recheck closed because snapshot handlers may dispose watcher.
      for (const error of [claudeError, codexError]) {
        if (error && !closed) {
          handlers.onError(error)
        }
      }
    })
    return {
      close: () => {
        closed = true
      }
    }
  }

  let closed = false
  let unsubscribe: (() => void) | null = null
  let receivedSnapshot = false
  let failed = false
  let latest: ProviderAccountsSnapshot | undefined
  let rosterRevision: number | undefined
  // Missing first snapshot otherwise looks perpetually loading; surface an error.
  const firstSnapshotTimer = window.setTimeout(() => {
    if (!closed && !receivedSnapshot && !failed) {
      handlers.onError(new Error('Timed out waiting for remote provider accounts.'))
    }
  }, REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS)

  void window.api.runtimeEnvironments
    .subscribe(
      {
        selector: target.environmentId,
        method: 'accounts.subscribe',
        timeoutMs: REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS
      },
      {
        onResponse: (response) => {
          if (closed) {
            return
          }
          const typed = response as RuntimeRpcResponse<ProviderAccountsSubscriptionMessage>
          if (typed.ok === false) {
            failed = true
            handlers.onError(new RuntimeRpcCallError(typed))
            return
          }
          const message = typed.result
          const delta = usageUpdates.readAccountUsageDelta(message)
          if (delta) {
            if (latest?.rateLimits && delta.rosterRevision === rosterRevision) {
              latest = {
                ...latest,
                rateLimits: usageUpdates.applyAccountUsageUpdates(latest.rateLimits, delta.updates)
              }
              handlers.onSnapshot(latest)
            } else {
              handlers.onError(new Error('Remote provider account usage lost its snapshot.'))
            }
            return
          }
          if ((message.type === 'ready' || message.type === 'snapshot') && message.snapshot) {
            receivedSnapshot = true
            latest = message.snapshot
            rosterRevision = usageUpdates.readAccountsRosterRevision(message)
            handlers.onSnapshot(latest)
          }
        },
        onError: (error) => {
          if (!closed) {
            handlers.onError(new Error(error.message))
          }
        },
        onClose: () => {
          if (closed) {
            return
          }
          if (!receivedSnapshot) {
            if (!failed) {
              handlers.onError(new Error('Remote provider account subscription closed.'))
            }
          } else {
            handlers.onClosedAfterSnapshot?.()
          }
        }
      }
    )
    .then((handle) => {
      unsubscribe = handle.unsubscribe
      if (closed) {
        unsubscribe()
      }
    })
    .catch((error: unknown) => {
      if (!closed) {
        handlers.onError(error)
      }
    })

  return {
    close: () => {
      closed = true
      window.clearTimeout(firstSnapshotTimer)
      unsubscribe?.()
    }
  }
}

// One-shot account snapshot for status-bar switcher menus.
export function fetchProviderAccountsSnapshot(
  target: RuntimeClientTarget
): Promise<ProviderAccountsSnapshot> {
  const ownerKey = getProviderAccountsOwnerKey(target)
  const pending = pendingProviderAccountsSnapshots.get(ownerKey)
  if (pending) {
    return pending
  }

  const request = new Promise<ProviderAccountsSnapshot>((resolve, reject) => {
    const watcher = watchProviderAccounts(target, {
      onSnapshot: (snapshot) => {
        watcher.close()
        resolve(snapshot)
      },
      onError: (error) => {
        watcher.close()
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
  pendingProviderAccountsSnapshots.set(ownerKey, request)
  const clearPending = (): void => {
    if (pendingProviderAccountsSnapshots.get(ownerKey) === request) {
      pendingProviderAccountsSnapshots.delete(ownerKey)
    }
  }
  // Share simultaneous switcher reads, never completed results or different owners’ requests.
  void request.then(clearPending, clearPending)
  return request
}

export async function removeClaudeProviderAccount(
  target: RuntimeClientTarget,
  accountId: string
): Promise<accounts.ClaudeRateLimitAccountsState> {
  if (target.kind === 'environment') {
    return callRuntimeRpc<accounts.ClaudeRateLimitAccountsState>(
      target,
      'accounts.removeClaude',
      { accountId },
      mutationOptions
    )
  }
  return window.api.claudeAccounts.remove({ accountId })
}

export async function removeCodexProviderAccount(
  target: RuntimeClientTarget,
  accountId: string
): Promise<accounts.CodexRateLimitAccountsState> {
  if (target.kind === 'environment') {
    return callRuntimeRpc<accounts.CodexRateLimitAccountsState>(
      target,
      'accounts.removeCodex',
      { accountId },
      mutationOptions
    )
  }
  return window.api.codexAccounts.remove({ accountId })
}

type ProviderAccountRename = { accountId: string; displayName: string | null }

async function renameOnHost<T>(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  method: 'accounts.renameClaude' | 'accounts.renameCodex',
  rename: ProviderAccountRename,
  hostLabel: string | null
): Promise<T> {
  try {
    return await callRuntimeRpc<T>(target, method, rename, mutationOptions)
  } catch (error) {
    throw renameUnsupportedOnOldHost(error, hostLabel)
  }
}

/** Hosts older than account names lack the rename methods; say what to do instead of the raw RPC error. */
export function renameUnsupportedOnOldHost(error: unknown, hostLabel: string | null): unknown {
  if (!(error instanceof RuntimeRpcCallError && error.code === 'method_not_found')) {
    return error
  }
  return new Error(
    hostLabel === null
      ? translate(
          'accounts.rename.unsupportedHostNoName',
          'Update Orca on the remote server to change this setting there.'
        )
      : translate(
          'accounts.rename.unsupportedHost',
          'Update Orca on {{host}} to change this setting there.',
          { host: hostLabel }
        )
  )
}

export function renameClaudeProviderAccount(
  target: RuntimeClientTarget,
  rename: ProviderAccountRename,
  hostLabel: string | null
): Promise<accounts.ClaudeRateLimitAccountsState> {
  return target.kind === 'environment'
    ? renameOnHost(target, 'accounts.renameClaude', rename, hostLabel)
    : window.api.claudeAccounts.rename(rename)
}

export function renameCodexProviderAccount(
  target: RuntimeClientTarget,
  rename: ProviderAccountRename,
  hostLabel: string | null
): Promise<accounts.CodexRateLimitAccountsState> {
  return target.kind === 'environment'
    ? renameOnHost(target, 'accounts.renameCodex', rename, hostLabel)
    : window.api.codexAccounts.rename(rename)
}

export function setCodexAutoUseExpiringReset(
  target: RuntimeClientTarget,
  setting: { accountId: string; enabled: boolean }
): Promise<accounts.CodexRateLimitAccountsState> {
  return target.kind === 'environment'
    ? callRuntimeRpc<accounts.CodexRateLimitAccountsState>(
        target,
        'accounts.setCodexAutoUseExpiringReset',
        setting,
        mutationOptions
      )
    : window.api.codexAccounts.setAutoUseExpiringReset(setting)
}
