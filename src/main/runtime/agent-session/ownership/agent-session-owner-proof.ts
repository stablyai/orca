import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome,
  type AgentSessionLaunchedAccount
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  withAcquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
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

/** Where the runtime at `fence` launched, when its provider reports a home or a saved account.
 *  A saved account alone (agy's) ran in the home the record keeps, or the one it moved to. */
export function launchedAgentSessionAccount(
  record: AgentSessionRecord,
  args: {
    fence: number
    launchedAccountHome?: AgentSessionAccountHome
    awaitingOpen?: true
    launchedAccountId?: string
    accountAcquisition?: { recipe: ClaudeAccountRecipe }
    movedAccountHome?: AgentSessionAccountHome
    reattached?: true
  }
): AgentSessionLaunchedAccount | undefined {
  // A reattached agent launched before this fence: the launch resolved now names the account
  // selected now, which may not be the one it runs on.
  if (args.reattached) {
    return record.launchedAccount && { ...record.launchedAccount, fence: args.fence }
  }
  // Until Codex opens the thread, a retry must still compare against the last successful home.
  if (
    args.awaitingOpen &&
    record.provider === 'codex' &&
    record.providerHandleChain.length &&
    args.launchedAccountHome &&
    !agentSessionAccountHomesEqual(
      record.launchedAccount?.accountHome ?? record.accountHome,
      args.launchedAccountHome
    )
  ) {
    return record.launchedAccount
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

/** Construction observation and owner proof share the record's existing transaction. */
export function createAgentSessionOwnerProof(
  mutate: (
    id: string,
    transition: (record: AgentSessionRecord) => AgentSessionRecord
  ) => Promise<AgentSessionRecord>,
  leaseTtlMs: number
) {
  return (args: {
    sessionId: string
    fence: number
    link?: AgentSessionProviderHandleLink
    now: number
    leaseTtlMs?: number
    accountAcquisition?: { generation: string; recipe: ClaudeAccountRecipe }
    /** The account this runtime launched under, when the provider reports one. */
    launchedAccountHome?: AgentSessionAccountHome
    awaitingOpen?: true
    /** The saved account it launched on, where one home holds several. */
    launchedAccountId?: string
    /** The home a chat with no conversation yet moved to at this launch. */
    movedAccountHome?: AgentSessionAccountHome
    /** A kept agent was reattached, so the record's launched account still holds. */
    reattached?: true
  }): Promise<AgentSessionRecord> =>
    mutate(args.sessionId, (record) => {
      const { launchedAccount: _previous, ...proved } = withAcquiredAgentSessionAccount(
        proveAgentSessionOwner({
          record,
          fence: args.fence,
          ...(args.link ? { link: args.link } : {}),
          now: args.now,
          leaseTtlMs: args.leaseTtlMs ?? leaseTtlMs
        }),
        args.accountAcquisition
      )
      // A runtime that reports no account leaves no stale claim about where this fence ran.
      const launchedAccount = launchedAgentSessionAccount(record, args)
      const launched = launchedAccount ? { ...proved, launchedAccount } : proved
      return withMovedAccountHome(launched, record, args.movedAccountHome)
    })
}

/** A spawn-time handle is already proven when open confirms the account without a new link. */
export function recordOpenedAccount(args: {
  record: AgentSessionRecord
  fence: number
  accountHome: AgentSessionAccountHome
  now: number
}): AgentSessionRecord {
  const { record, fence, accountHome, now } = args
  const { lease } = record
  const head = record.providerHandleChain.at(-1)
  if (
    record.provider !== 'codex' ||
    lease.claimStatus !== 'live' ||
    lease.runtimeFence !== fence ||
    head?.mintedAtFence !== fence ||
    head.linkId !== lease.provenHandleLinkId
  ) {
    throw new Error('agent_session_ownership_unknown')
  }
  return { ...record, launchedAccount: { fence, accountHome }, updatedAt: now }
}
