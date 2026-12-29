import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import {
  applyAccountUsageUpdates,
  readAccountUsageDelta,
  readAccountsRosterRevision
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  readPausedAccounts,
  withCodebuddyStateFallback,
  type ProviderAccountsHandlers,
  type ProviderAccountsSnapshot,
  type ProviderAccountsSubscriptionMessage
} from './provider-accounts-stream-payload'
import { translate } from '@/i18n/i18n'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export type { ProviderAccountsSnapshot } from './provider-accounts-stream-payload'
export {
  normalizeOmittedCodebuddySlot,
  withCodebuddyStateFallback
} from './provider-accounts-stream-payload'

const REMOTE_ACCOUNTS_FIRST_SNAPSHOT_TIMEOUT_MS = 15_000
// Selection applies before slow usage refreshes; allow time so broken auth does not report an already-applied switch as failed.
export const REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS = 30_000
const pendingProviderAccountsSnapshots = new Map<string, Promise<ProviderAccountsSnapshot>>()

export function getProviderAccountsOwnerKey(target: RuntimeClientTarget): string {
  // Prefix target kinds because user-chosen remote IDs such as local can collide with desktop pending reads.
  return target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}

export type ProviderAccountsWatcher = {
  close: () => void
}

export function emptyClaudeAccountsState(): ClaudeRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

export function emptyCodexAccountsState(): CodexRateLimitAccountsState {
  return { accounts: [], activeAccountId: null, activeAccountIdsByRuntime: { host: null, wsl: {} } }
}

function providerAccountsLoadError(provider: 'Claude' | 'Codex', cause: unknown): Error {
  const message = String((cause as Error)?.message ?? cause)
  return new Error(`Could not load ${provider} accounts: ${message}`)
}

// Local services use one-shot reads/refetch after mutations. Remote accounts.subscribe supplies immediate snapshot and later usage; avoid accounts.list, which can block minutes behind broken-auth usage refresh.
export function watchProviderAccounts(
  target: RuntimeClientTarget,
  handlers: ProviderAccountsHandlers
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
  let receivedReady = false
  let ended = false
  let failed = false
  let latest: ProviderAccountsSnapshot | undefined
  let rosterRevision: number | undefined
  // Missing first snapshot otherwise looks perpetually loading; surface an error.
  const firstSnapshotTimer = window.setTimeout(() => {
    if (!closed && !ended && !latest && !failed) {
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
          if (closed || ended) {
            return
          }
          const typed = response as RuntimeRpcResponse<ProviderAccountsSubscriptionMessage>
          if (typed.ok === false) {
            failed = true
            handlers.onError(new RuntimeRpcCallError(typed))
            return
          }
          const message = typed.result
          const delta = readAccountUsageDelta(message)
          if (delta) {
            if (latest?.rateLimits && delta.rosterRevision === rosterRevision) {
              latest = {
                ...latest,
                rateLimits: applyAccountUsageUpdates(latest.rateLimits, delta.updates)
              }
              handlers.onSnapshot(latest)
            } else {
              handlers.onError(new Error('Remote provider account usage lost its snapshot.'))
            }
            return
          }
          if (message.type === 'switching') {
            const paused = receivedReady ? readPausedAccounts(message.switching) : undefined
            if (paused !== undefined) {
              handlers.onSwitching?.(paused)
            }
            return
          }
          if ((message.type === 'ready' || message.type === 'snapshot') && message.snapshot) {
            receivedReady ||= message.type === 'ready'
            latest = withCodebuddyStateFallback(message.snapshot)
            rosterRevision = readAccountsRosterRevision(message)
            handlers.onSnapshot(
              latest,
              message.type === 'ready' ? (readPausedAccounts(message.switching) ?? null) : undefined
            )
          }
        },
        onError: (error) => {
          if (!closed && !ended) {
            handlers.onError(new Error(error.message))
          }
        },
        onClose: () => {
          if (closed || ended) {
            return
          }
          ended = true
          if (!latest) {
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

/** Always starts its own read; a shared one may predate a change the caller has to see. */
export function readFreshProviderAccountsSnapshot(
  target: RuntimeClientTarget
): Promise<ProviderAccountsSnapshot> {
  return new Promise((resolve, reject) => {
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

  const request = readFreshProviderAccountsSnapshot(target)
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
): Promise<ClaudeRateLimitAccountsState> {
  if (target.kind === 'environment') {
    return callRuntimeRpc(
      target,
      'accounts.removeClaude',
      { accountId },
      { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
    )
  }
  return window.api.claudeAccounts.remove({ accountId })
}

export async function removeCodexProviderAccount(
  target: RuntimeClientTarget,
  accountId: string
): Promise<CodexRateLimitAccountsState> {
  if (target.kind === 'environment') {
    return callRuntimeRpc(
      target,
      'accounts.removeCodex',
      { accountId },
      { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
    )
  }
  return window.api.codexAccounts.remove({ accountId })
}

type ProviderAccountRename = { accountId: string; displayName: string | null }

async function renameOnHost<Method extends 'accounts.renameClaude' | 'accounts.renameCodex'>(
  target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
  method: Method,
  rename: ProviderAccountRename,
  hostLabel: string | null
): Promise<RpcResultByMethod[Method]> {
  try {
    return await callRuntimeRpc<RpcResultByMethod[Method]>(target, method, rename, {
      timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS
    })
  } catch (error) {
    throw renameUnsupportedOnOldHost(error, hostLabel)
  }
}

/** Hosts older than account names lack the rename methods; say what to do instead of the raw RPC error. */
export function renameUnsupportedOnOldHost(error: unknown, hostLabel: string | null): unknown {
  if (!isMethodMissing(error, HOSTS_BEFORE.v1_4_292)) {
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
): Promise<ClaudeRateLimitAccountsState> {
  return target.kind === 'environment'
    ? renameOnHost(target, 'accounts.renameClaude', rename, hostLabel)
    : window.api.claudeAccounts.rename(rename)
}

export function renameCodexProviderAccount(
  target: RuntimeClientTarget,
  rename: ProviderAccountRename,
  hostLabel: string | null
): Promise<CodexRateLimitAccountsState> {
  return target.kind === 'environment'
    ? renameOnHost(target, 'accounts.renameCodex', rename, hostLabel)
    : window.api.codexAccounts.rename(rename)
}
