import { defineMethod, type RpcContext } from '../../core'
import { requireInstalledStructuredHost } from '../structured-sessions/creation/structured-agent-session-gate'
import {
  ListChatAccountsParams,
  SelectChatAccountParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
import type {
  CodexChatAccounts,
  CodexChatAccountSelection
} from '../../../../../shared/agent-accounts/codex/codex-chat-account'
import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import type { AgentSessionAccountOverride } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-override'
import { agentSessionAccountHomePath } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountInlineLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import { getSystemCodexHomePath } from '../../../../codex/configuration/homes/codex-home-paths'
import { assertCodexThreadAlreadyInHome } from '../../../../codex/history/resume/codex-thread-account-move'
import { rateLimitSpentUntil } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'

function accountId(
  accounts: CodexRateLimitAccountsState,
  override: AgentSessionAccountOverride | null | undefined
): string | null {
  if (override) {
    return override.kind === 'managed' ? override.id : null
  }
  return accounts.activeAccountIdsByRuntime
    ? accounts.activeAccountIdsByRuntime.host
    : accounts.activeAccountId
}

function accountLabel(roster: CodexRateLimitAccountsState, id: string | null): string {
  const managed = roster.accounts.find((entry) => entry.id === id)
  return managed
    ? getManagedAccountInlineLabel(managed)
    : (roster.systemDefault?.email ?? 'System default')
}

async function requireCodexChat(ctx: RpcContext, sessionId: string) {
  if (ctx.caller?.kind === 'paired-device' || ctx.clientKind === 'mobile') {
    throw new Error('Chat account selection is available on the chat’s own computer.')
  }
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  const record = host.deps.store.getRecord(sessionId)
  if (!record) {
    throw new Error(`No chat found for "${sessionId}". Pass a copied chat tab ID or a bot chat ID.`)
  }
  if (record.provider !== 'codex') {
    throw new Error('Chat account selection is available for Codex chats.')
  }
  if (
    record.location.executionHostId !== host.deps.store.hostId ||
    record.location.wslDistro !== null
  ) {
    throw new Error('Chat account selection requires a native Codex chat on this computer.')
  }
  return { host, record }
}

export const CODEX_CHAT_ACCOUNT_METHODS = [
  defineMethod({
    name: 'accounts.listForChat',
    permission: 'accounts-admin',
    params: ListChatAccountsParams,
    handler: async ({ sessionId }, ctx): Promise<CodexChatAccounts> => {
      const { record } = await requireCodexChat(ctx, sessionId)
      const accounts = await ctx.runtime.readCodexChatAccountRoster()
      return {
        sessionId,
        accounts: {
          ...accounts,
          accounts: accounts.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
        },
        chatAccountId: accountId(accounts, record.accountOverride),
        followsHost: !record.accountOverride
      }
    }
  }),
  defineMethod({
    name: 'accounts.selectForChat',
    permission: 'accounts-admin',
    params: SelectChatAccountParams,
    handler: async ({ sessionId, account }, ctx): Promise<CodexChatAccountSelection> => {
      const { host } = await requireCodexChat(ctx, sessionId)
      const store = host.deps.store
      const record = store.requireWritableRecord(sessionId)
      const settings = ctx.runtime.requireStore().getSettings()
      const roster = await ctx.runtime.readCodexChatAccountRoster()
      const override: AgentSessionAccountOverride | null =
        account === 'default'
          ? null
          : account === 'system'
            ? { kind: 'system' }
            : { kind: 'managed', id: account }
      if (override?.kind === 'managed') {
        await ctx.runtime.assertCodexChatAccountSignedIn(override.id)
      }
      const destination = await ctx.runtime.resolveStructuredAgentLaunchAccountHome({
        ...record,
        accountOverride: override
      })
      const destinationPath = agentSessionAccountHomePath(destination)
      const system = getSystemCodexHomePath()
      const head = record.providerHandleChain.at(-1)?.handle.nativeId
      if (
        head &&
        destinationPath &&
        normalizeRuntimePathForComparison(destinationPath) ===
          normalizeRuntimePathForComparison(system) &&
        normalizeRuntimePathForComparison(agentSessionAccountHomePath(record.accountHome) ?? '') !==
          normalizeRuntimePathForComparison(system)
      ) {
        await assertCodexThreadAlreadyInHome(head, system)
      }
      const usage =
        destination &&
        (await host.deps.usageLimitAutoContinue
          ?.accountUsage?.('codex', destination, override ?? undefined)
          .catch(() => undefined))
      const reading = usage?.account?.read()
      if (reading && isCodexUsageSignInRequired(reading)) {
        throw new Error('This Codex account needs to sign in again.')
      }
      const resetsAt = reading?.status === 'ok' ? rateLimitSpentUntil(reading) : undefined
      const result = await host.serialize(sessionId, () => {
        return store.updateRecord(
          sessionId,
          { kind: 'account-override', account: override, now: Date.now() },
          () => {
            const current = store.getRecord(sessionId)
            if (
              !current ||
              current.accountOverride !== record.accountOverride ||
              current.providerHandleChain.at(-1)?.handle.nativeId !== head ||
              ctx.runtime.requireStore().getSettings() !== settings
            ) {
              throw new Error('The chat or its accounts changed. Try switching again.')
            }
          }
        )
      })
      const currentPath = agentSessionAccountHomePath(
        result.launchedAccount?.accountHome ?? result.accountHome
      )
      const runningAccount = settings.codexManagedAccounts?.find(
        (entry) =>
          normalizeRuntimePathForComparison(entry.managedHomePath) ===
          normalizeRuntimePathForComparison(currentPath ?? '')
      )
      return {
        sessionId,
        accountLabel: accountLabel(roster, accountId(roster, override)),
        followsHost: override === null,
        ...(typeof resetsAt === 'number' && resetsAt > Date.now() ? { resetsAt } : {}),
        ...(result.lastTurn?.state === 'open' && result.lease.claimStatus === 'live'
          ? { runningAccountLabel: accountLabel(roster, runningAccount?.id ?? null) }
          : {})
      }
    }
  })
]
