import { isDeepStrictEqual } from 'node:util'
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
import {
  sameAgentSessionAccountOverride,
  type AgentSessionAccountOverride
} from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-override'
import { agentSessionAccountHomePath } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { getManagedAccountInlineLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import {
  assertCodexThreadAccountDestination,
  assertCodexThreadAlreadyInHome
} from '../../../../codex/history/resume/codex-thread-account-move'
import { getSystemCodexHomePath } from '../../../../codex/configuration/homes/codex-home-paths'
import { rateLimitSpentUntil } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  clearedInto,
  resolveLineageRunningSession
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import type { AgentAccountSwitchNotice } from '../../../../../shared/native-chat/transcript/notices/agent-account-switch-notice'
import type { AgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { agentAccountSwitchRow } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-saved-account-switch'
import { writeStructuredAgentSessionOrcaNote } from '../../../../native-chat/agent-session-wire/structured-agent-session-orca-note'
import { readSavedUsageLimitCut } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import {
  isUsageLimitChatOpen,
  usageLimitCutContinuable
} from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'

async function systemHistoryBlock(record: AgentSessionRecord): Promise<string | undefined> {
  const threadId = record.providerHandleChain.at(-1)?.handle.nativeId
  if (!threadId) {
    return undefined
  }
  // A picker preview is optional; selection performs the authoritative history check.
  const signal = AbortSignal.timeout(500)
  try {
    await assertCodexThreadAlreadyInHome(threadId, getSystemCodexHomePath(), signal)
  } catch (error) {
    if (!signal.aborted) {
      return error instanceof Error ? error.message : String(error)
    }
  }
  return undefined
}

async function readHeldChat(host: StructuredAgentSessionHost, id: string, turnItemId: string) {
  const { store, journalDatabase } = host.deps
  const cut = await readSavedUsageLimitCut(journalDatabase, id)
  return cut?.turnItemId === turnItemId && isUsageLimitChatOpen(store, id) ? cut : null
}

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
  const store = host.deps.store
  const live = resolveLineageRunningSession({ getRecord: store.getConversation }, sessionId)
  const record = live.kind !== 'unverifiable' && store.getRecord(live.sessionId)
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
    handler: async ({ sessionId, checkSystemHistory }, ctx): Promise<CodexChatAccounts> => {
      const { record } = await requireCodexChat(ctx, sessionId)
      const accounts = await ctx.runtime.readCodexChatAccountRoster()
      const systemHistoryBlocked = checkSystemHistory ? await systemHistoryBlock(record) : undefined
      return {
        sessionId: record.sessionId,
        accounts: {
          ...accounts,
          accounts: accounts.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
        },
        chatAccountId: accountId(accounts, record.accountOverride),
        followsHost: !record.accountOverride,
        ...(systemHistoryBlocked ? { systemHistoryBlocked } : {})
      }
    }
  }),
  defineMethod({
    name: 'accounts.selectForChat',
    permission: 'accounts-admin',
    params: SelectChatAccountParams,
    handler: async (
      { sessionId: requestedSessionId, account, turnItemId },
      ctx
    ): Promise<CodexChatAccountSelection> => {
      const { host, record: resolved } = await requireCodexChat(ctx, requestedSessionId)
      const store = host.deps.store
      const sessionId = resolved.sessionId
      const record = store.requireWritableRecord(sessionId)
      const settings = ctx.runtime.requireStore().getSettings()
      const roster = await ctx.runtime.readCodexChatAccountRoster()
      const override: AgentSessionAccountOverride | null =
        account === 'default'
          ? null
          : account === 'system'
            ? { kind: 'system' }
            : { kind: 'managed', id: account }
      const to = accountLabel(roster, accountId(roster, override))
      const selection = { sessionId, accountLabel: to, followsHost: override === null }
      const head = record.providerHandleChain.at(-1)?.handle.nativeId
      const stillCurrent = () => {
        const current = store.getRecord(sessionId)
        return (
          current !== null &&
          current.provider === record.provider &&
          clearedInto(current) === null &&
          current.accountOverride === record.accountOverride &&
          current.launchedAccount === record.launchedAccount &&
          current.providerHandleChain.at(-1)?.handle.nativeId === head &&
          ctx.runtime.requireStore().getSettings() === settings
        )
      }
      if (sameAgentSessionAccountOverride(record.accountOverride, override)) {
        if (turnItemId && !(await readHeldChat(host, sessionId, turnItemId))) {
          throw new Error('This chat is no longer waiting on that usage limit.')
        }
        if (!stillCurrent()) {
          throw new Error('The chat or its accounts changed. Try switching again.')
        }
        return { ...selection, alreadySelected: true }
      }
      const journal = turnItemId ? (await host.conversation(sessionId)).journal : undefined
      const note = (notice: AgentAccountSwitchNotice) =>
        turnItemId &&
        journal &&
        writeStructuredAgentSessionOrcaNote(
          host,
          sessionId,
          `chat-account-switch:${'reason' in notice ? 'failed:' : ''}${turnItemId}`,
          agentAccountSwitchRow(notice),
          journal
        ).catch((error: unknown) => {
          host.deps.logger.warn('recording the chat account switch notice failed', {
            scope: 'chat-account-switch',
            sessionId,
            error
          })
        })
      let resetsAt: number | null | undefined
      try {
        if (override?.kind === 'managed') {
          await ctx.runtime.assertCodexChatAccountSignedIn(override.id)
        }
        const destination = await ctx.runtime.resolveStructuredAgentLaunchAccountHome({
          ...record,
          accountOverride: override
        })
        const destinationPath = agentSessionAccountHomePath(destination)
        const sourcePath = agentSessionAccountHomePath(
          record.launchedAccount?.accountHome ?? record.accountHome
        )
        if (
          head &&
          sourcePath &&
          destinationPath &&
          normalizeRuntimePathForComparison(sourcePath) !==
            normalizeRuntimePathForComparison(destinationPath)
        ) {
          await assertCodexThreadAccountDestination({
            threadId: head,
            fromHome: sourcePath,
            toHome: destinationPath,
            requireSource: turnItemId !== undefined || record.lastTurn?.state === 'settled'
          })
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
        resetsAt = reading?.status === 'ok' ? rateLimitSpentUntil(reading) : undefined
      } catch (error) {
        if (turnItemId) {
          await host.serialize(sessionId, async () => {
            if (stillCurrent() && (await readHeldChat(host, sessionId, turnItemId))) {
              await note({ to, reason: error instanceof Error ? error.message : String(error) })
            }
          })
        }
        throw error
      }
      const result = await host.serialize(sessionId, async () => {
        const cut = turnItemId ? await readHeldChat(host, sessionId, turnItemId) : null
        if (turnItemId && !cut) {
          throw new Error('This chat is no longer waiting on that usage limit.')
        }
        const result = await store.updateRecord(
          sessionId,
          { kind: 'account-override', account: override, now: Date.now() },
          () => {
            if (!stillCurrent()) {
              throw new Error('The chat or its accounts changed. Try switching again.')
            }
          }
        )
        if (cut && result !== record) {
          await note({
            to,
            scope: 'chat',
            ...(typeof resetsAt === 'number' &&
            resetsAt > Date.now() &&
            usageLimitCutContinuable(host.deps, sessionId, cut)
              ? { resetsAt }
              : {})
          })
        }
        return result
      })
      if (result !== record) {
        void host.usageLimitContinue.tick()
      }
      const currentPath = agentSessionAccountHomePath(
        result.launchedAccount?.accountHome ?? result.accountHome
      )
      const runningAccount = settings.codexManagedAccounts?.find(
        (entry) =>
          normalizeRuntimePathForComparison(entry.managedHomePath) ===
          normalizeRuntimePathForComparison(currentPath ?? '')
      )
      if (!sameAgentSessionAccountOverride(record.accountOverride, result.accountOverride)) {
        void host
          .releaseOffAccount(sessionId, () => {
            const current = store.getRecord(sessionId)
            return (
              current !== null &&
              clearedInto(current) === null &&
              isDeepStrictEqual(current.accountOverride, result.accountOverride) &&
              ctx.runtime.requireStore().getSettings() === settings
            )
          })
          .catch((error: unknown) => {
            host.deps.logger.warn('releasing the chat’s previous account failed', {
              scope: 'chat-account-switch',
              sessionId,
              error
            })
          })
      }
      return {
        ...selection,
        ...(typeof resetsAt === 'number' && resetsAt > Date.now() ? { resetsAt } : {}),
        ...(result.lastTurn?.state === 'open' && result.lease.claimStatus === 'live'
          ? { runningAccountLabel: accountLabel(roster, runningAccount?.id ?? null) }
          : {})
      }
    }
  })
]
