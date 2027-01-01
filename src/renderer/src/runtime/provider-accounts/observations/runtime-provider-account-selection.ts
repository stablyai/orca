import type {
  ClaudeAccountSelectResult,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { manualAccountMovesEnabled } from '#shared/agent-accounts/manual-account-moves'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import { readClaudeRunningSessionsPolicy } from '@/lib/provider-accounts/claude-account-switch-prompt'
import {
  readFreshProviderAccountsSnapshot,
  REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS
} from './runtime-provider-accounts-client'

export type ProviderAccountSelection = {
  accountId: string | null
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
}

export function claudeRemoteWslDefaultUnavailableMessage(): string {
  return translate(
    'accounts.selection.claudeRemoteWslDefaultUnavailable',
    "Switching this host's WSL lane back to the Claude CLI login isn't available from here yet."
  )
}

export async function selectClaudeProviderAccount(
  target: RuntimeClientTarget,
  selection: ProviderAccountSelection
): Promise<ClaudeAccountSelectResult> {
  if (target.kind === 'environment') {
    // No targeted Claude select RPC: a null ID would clear the host's own slot, not its WSL lane.
    if (selection.runtime === 'wsl' && selection.accountId === null) {
      throw new Error(claudeRemoteWslDefaultUnavailableMessage())
    }
    return callRuntimeRpc(
      target,
      'accounts.selectClaude',
      manualAccountMovesEnabled('claude')
        ? // An older server ignores asksToMove; 'ask' has it leave sessions running and report them.
          { accountId: selection.accountId, asksToMove: true, runningSessions: 'ask' }
        : // Why the policy: the server's own setting is not the one this app's Settings edits.
          { accountId: selection.accountId, runningSessions: readClaudeRunningSessionsPolicy() },
      { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
    )
  }
  return window.api.claudeAccounts.select(selection)
}

export async function selectCodexProviderAccount(
  target: RuntimeClientTarget,
  selection: ProviderAccountSelection
): Promise<CodexRateLimitAccountsState> {
  if (target.kind === 'environment') {
    // Plain selectCodex has no target, so a null ID would clear the host slot instead of the WSL lane.
    // Concrete IDs stay on it: the host derives their lane, and older hosts lack the targeted RPC.
    if (selection.runtime === 'wsl' && selection.accountId === null) {
      return callRuntimeRpc(
        target,
        'accounts.selectCodexForTarget',
        {
          accountId: selection.accountId,
          // A blank distro becomes null, which the host treats as every WSL lane.
          target: { runtime: 'wsl', wslDistro: selection.wslDistro?.trim() || null }
        },
        { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
      )
    }
    return callRuntimeRpc(
      target,
      'accounts.selectCodex',
      { accountId: selection.accountId },
      { timeoutMs: REMOTE_ACCOUNT_MUTATION_TIMEOUT_MS }
    )
  }
  return window.api.codexAccounts.select(selection)
}

/** The host saves a selection before its slower follow-up work, so a failed call can still have switched.
 * Returns the host's accounts if it did; otherwise throws the original failure. */
export async function readCodexAccountsIfSwitched(
  target: RuntimeClientTarget,
  failure: unknown,
  hasSwitched: (accounts: CodexRateLimitAccountsState) => boolean
): Promise<CodexRateLimitAccountsState> {
  const snapshot = await readFreshProviderAccountsSnapshot(target).catch(() => null)
  if (!snapshot || snapshot.failedProviders?.includes('codex') || !hasSwitched(snapshot.codex)) {
    throw failure
  }
  console.warn('Codex account switch applied although the call failed:', failure)
  return snapshot.codex
}
