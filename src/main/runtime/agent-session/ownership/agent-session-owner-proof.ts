import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  MAX_LAUNCHED_RUN_KEY_CHARS,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccount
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
  return moved && record.providerHandleChain.length === 0
    ? { ...proved, accountHome: moved }
    : proved
}

export function launchedRunKey(
  record: Pick<AgentSessionRecord, 'lastRunPlacement'>,
  fence: number
): string | undefined {
  const placement = agentSessionRunPlacement(record)
  if (!placement || placement.fence !== fence) {
    return undefined
  }
  if (placement.kind === 'direct') {
    return 'direct'
  }
  const serialized = JSON.stringify([
    placement.daemon.instance,
    placement.relayId,
    ...(placement.workload ? [placement.workload] : [])
  ])
  return serialized.length <= MAX_LAUNCHED_RUN_KEY_CHARS ? serialized : undefined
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
  const currentRunKey = launchedRunKey(record, args.fence)
  // A reattached agent launched before this fence: the launch resolved now names the account
  // selected now, which may not be the one it runs on.
  if (args.reattached) {
    const previous = record.launchedAccount
    if (!previous) {
      return undefined
    }
    if (
      previous.runKey !== undefined &&
      currentRunKey !== undefined &&
      previous.runKey !== currentRunKey
    ) {
      return undefined
    }
    const runKey = currentRunKey ?? previous.runKey
    return { ...previous, fence: args.fence, ...(runKey ? { runKey } : {}) }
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
  return {
    fence: args.fence,
    accountHome,
    ...(accountId ? { accountId } : {}),
    ...(currentRunKey ? { runKey: currentRunKey } : {})
  }
}

export type AgentSessionOwnerProofArgs = {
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
      record,
      fence: args.fence,
      ...(args.link ? { link: args.link } : {}),
      now: args.now,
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
