import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AgentSessionAccountHome,
  AgentSessionLaunchedAccount,
  AgentSessionLaunchedAccountRoute
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  acquiredAgentSessionAccount,
  withAcquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { isUnnamedAgyLogin } from '../../../antigravity/login/agy-login-key'
import { proveAgentSessionOwner } from './agent-session-lease-transitions'

/** Discriminated execution-account proof constructed below acquire from the winning connection. */
export type AgentSessionLaunchAccountProof =
  | {
      kind: 'kept'
      accountAcquisitionGeneration?: string
      /** Proven saved-account key from a kept process's launch note (e.g. agy). */
      keptAccountKey?: string
    }
  | {
      kind: 'fresh'
      copyHome?: true
      route: AgentSessionLaunchedAccountRoute
      accountHome?: AgentSessionAccountHome
      /** Saved account ID (for `managed`) or special auth route token (for `unknown`, e.g. agy). */
      accountId?: string
      movedAccountHome?: AgentSessionAccountHome
      accountAcquisition?: { generation: string; recipe: ClaudeAccountRecipe }
    }
  | {
      kind: 'untracked'
      movedAccountHome?: AgentSessionAccountHome
    }

/** A chat with no conversation yet that launched in another home keeps that home from now on;
 *  one with a conversation never moves, since its history lives where it started. */
export function withMovedAccountHome<T extends AgentSessionRecord>(
  proved: T,
  record: AgentSessionRecord,
  moved: AgentSessionAccountHome | undefined
): T {
  return moved && record.providerHandleChain.length === 0
    ? { ...proved, accountHome: moved }
    : proved
}

/** Where the runtime at `fence` launched, derived solely from the winning connection's proof. */
export function launchedAgentSessionAccount(
  record: AgentSessionRecord,
  args: {
    fence: number
    launchAccount: AgentSessionLaunchAccountProof
  }
): AgentSessionLaunchedAccount | undefined {
  const { launchAccount } = args
  if (launchAccount.kind === 'untracked') {
    return undefined
  }
  // A reattached agent launched before this fence: the launch resolved now names the account
  // selected now, which may not be the one it runs on.
  if (launchAccount.kind === 'kept') {
    const previous = record.launchedAccount
    const run = agentSessionRunPlacement(record)
    // A replacement can survive a crash between its process commit and its first owner proof.
    if (
      !previous ||
      (record.lastRunPlacement !== undefined &&
        (run?.kind !== 'relayed' ||
          run.fence !== args.fence ||
          previous.fence < (run.launchFence ?? run.fence)))
    ) {
      return undefined
    }
    return {
      ...previous,
      fence: args.fence,
      ...(isUnnamedAgyLogin(record.provider, previous.accountId) ? { route: 'unknown' } : {})
    }
  }
  const recipe = launchAccount.accountAcquisition?.recipe
  const rawRoute = recipe ? recipe.route : launchAccount.route
  const accountId =
    recipe?.route === 'managed'
      ? recipe.accountId
      : recipe?.route === 'system'
        ? undefined
        : rawRoute === 'system'
          ? undefined
          : launchAccount.accountId
  const route: AgentSessionLaunchedAccountRoute =
    rawRoute === 'managed' && (!accountId || isUnnamedAgyLogin(record.provider, accountId))
      ? 'unknown'
      : rawRoute
  const accountHome =
    launchAccount.accountHome ??
    (accountId
      ? withMovedAccountHome(record, record, launchAccount.movedAccountHome).accountHome
      : undefined)
  if (!accountHome) {
    return undefined
  }
  return {
    fence: args.fence,
    accountHome,
    route,
    ...(launchAccount.copyHome ? { copyHome: true as const } : {}),
    ...(accountId ? { accountId } : {})
  }
}

export type AgentSessionOwnerProofArgs = {
  sessionId: string
  fence: number
  link?: AgentSessionProviderHandleLink
  now: number
  leaseTtlMs?: number
  launchAccount: AgentSessionLaunchAccountProof
}

export function applyAgentSessionOwnerProof(
  record: AgentSessionRecord,
  args: AgentSessionOwnerProofArgs,
  defaultLeaseTtlMs: number
): AgentSessionRecord {
  const { launchAccount } = args
  // Read before proveAgentSessionOwner flips claimStatus to live on the new fence.
  const priorReceipt = launchAccount.kind === 'kept' ? acquiredAgentSessionAccount(record) : null
  const launchedAccount = launchedAgentSessionAccount(record, args)
  const accountAcquisition =
    launchAccount.kind === 'kept'
      ? launchAccount.accountAcquisitionGeneration && priorReceipt && launchedAccount
        ? { generation: launchAccount.accountAcquisitionGeneration, recipe: priorReceipt.recipe }
        : undefined
      : launchAccount.kind === 'fresh'
        ? launchAccount.accountAcquisition
        : undefined
  const movedAccountHome =
    launchAccount.kind === 'kept' ? undefined : launchAccount.movedAccountHome
  const { launchedAccount: _previous, ...proved } = withAcquiredAgentSessionAccount(
    proveAgentSessionOwner({
      ...args,
      record,
      leaseTtlMs: args.leaseTtlMs ?? defaultLeaseTtlMs
    }),
    accountAcquisition
  )
  // A runtime that reports no account leaves no stale claim about where this fence ran.
  const launched = launchedAccount ? { ...proved, launchedAccount } : proved
  return withMovedAccountHome(launched, record, movedAccountHome)
}

/** Construction observation and owner proof share the record's existing transaction. */
export function createAgentSessionOwnerProof(
  mutate: (
    id: string,
    transition: (record: AgentSessionRecord) => AgentSessionRecord
  ) => Promise<AgentSessionRecord>,
  leaseTtlMs: number
) {
  return (args: AgentSessionOwnerProofArgs): Promise<AgentSessionRecord> =>
    mutate(args.sessionId, (record) => applyAgentSessionOwnerProof(record, args, leaseTtlMs))
}
