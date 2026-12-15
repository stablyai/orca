import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  AgentSessionAccountHome,
  AgentSessionLaunchedAccount
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  acquiredAgentSessionAccount,
  withAcquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { agentSessionRunPlacement } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { proveAgentSessionOwner } from './agent-session-lease-transitions'

/** A chat with no conversation yet that launched in another home keeps that home from now on;
 *  one with a conversation never moves, since its history lives where it started. */
export function withMovedAccountHome<T extends AgentSessionRecord>(
  proved: T,
  record: AgentSessionRecord,
  moved: AgentSessionAccountHome | undefined
): T {
  if ('roundRobinAccountId' in record.accountHome) {
    return proved
  }
  return moved && record.providerHandleChain.length === 0
    ? { ...proved, accountHome: moved }
    : proved
}

/** Where the runtime at `fence` launched, when its provider reports a home or a saved account.
 *  A saved account alone (agy's) ran in the home the record keeps, or the one it moved to. */
export function launchedAgentSessionAccount(
  record: AgentSessionRecord,
  args: {
    fence: number
    launchedAccountHome?: AgentSessionAccountHome
    launchedAccountId?: string
    accountAcquisition?: { recipe: ClaudeAccountRecipe }
    movedAccountHome?: AgentSessionAccountHome
    reattached?: true
  }
): AgentSessionLaunchedAccount | undefined {
  // A reattached agent launched before this fence: the launch resolved now names the account
  // selected now, which may not be the one it runs on.
  if (args.reattached) {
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
    return { ...previous, fence: args.fence }
  }
  // A managed Claude launch names its saved account only in its recipe; a later limit is charged to it.
  const recipe = args.accountAcquisition?.recipe
  const accountId =
    args.launchedAccountId ?? (recipe?.route === 'managed' ? recipe.accountId : undefined)
  const accountHome =
    args.launchedAccountHome ??
    (accountId
      ? withMovedAccountHome(record, record, args.movedAccountHome).accountHome
      : undefined)
  if (!accountHome) {
    return undefined
  }
  return { fence: args.fence, accountHome, ...(accountId ? { accountId } : {}) }
}

type AgentSessionOwnerProofArgs = {
  sessionId: string
  fence: number
  link?: AgentSessionProviderHandleLink
  now: number
  leaseTtlMs?: number
  accountAcquisition?: { generation: string; recipe: ClaudeAccountRecipe }
  /** The account this runtime launched under, when the provider reports one. */
  launchedAccountHome?: AgentSessionAccountHome
  /** The saved account it launched on, where one home holds several. */
  launchedAccountId?: string
  /** The home a chat with no conversation yet moved to at this launch. */
  movedAccountHome?: AgentSessionAccountHome
  /** A kept agent was reattached, so the record's launched account still holds. */
  reattached?: true
}

export function applyAgentSessionOwnerProof(
  record: AgentSessionRecord,
  args: AgentSessionOwnerProofArgs,
  defaultLeaseTtlMs: number
): AgentSessionRecord {
  // Read before proveAgentSessionOwner flips claimStatus to live on the new fence.
  const priorReceipt = args.reattached ? acquiredAgentSessionAccount(record) : null
  const launchedAccount = launchedAgentSessionAccount(record, args)
  const accountAcquisition = args.reattached
    ? args.accountAcquisition && priorReceipt && launchedAccount
      ? { generation: args.accountAcquisition.generation, recipe: priorReceipt.recipe }
      : undefined
    : args.accountAcquisition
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
  return withMovedAccountHome(launched, record, args.movedAccountHome)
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
