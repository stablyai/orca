import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getManagedAccountLookupNames } from '../../shared/agent-accounts/managed-account-display-names'
import { formatAccountsBlock } from './account-list-format'
import { resolveSavedAccountId } from './saved-account-choice'
import { chatSessionForTabId } from '../tab-reference/copied-tab-reference'
import { parseOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import type {
  CodexChatAccounts,
  CodexChatAccountSelection
} from '../../shared/agent-accounts/codex/codex-chat-account'

function readChatFlag(ctx: HandlerContext): string {
  const chat = ctx.flags.get('chat')
  if (typeof chat !== 'string' || !chat.trim()) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass a copied chat tab ID or a bot chat ID with --chat.'
    )
  }
  const address = chat.trim()
  const id =
    chatSessionForTabId(address) ??
    (address.startsWith(BOT_CHAT_ID_PREFIX) ? address.slice(BOT_CHAT_ID_PREFIX.length) : address)
  return parseOrcaSessionAddress(id) ?? id
}

function assertCodexChatAgent(agent: unknown): void {
  if (agent !== undefined && agent !== 'codex') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Chat account selection is available with --agent codex.'
    )
  }
}

export async function listChatAccounts(ctx: HandlerContext): Promise<void> {
  assertCodexChatAgent(ctx.flags.get('agent'))
  const response = await ctx.client.call<CodexChatAccounts>('accounts.listForChat', {
    sessionId: readChatFlag(ctx)
  })
  printResult(response, ctx.json, ({ accounts, chatAccountId }) =>
    formatAccountsBlock('Codex', accounts, { accountId: chatAccountId })
  )
}

export async function selectChatAccount(
  ctx: HandlerContext,
  agent: string,
  query: string
): Promise<void> {
  assertCodexChatAgent(agent)
  const sessionId = readChatFlag(ctx)
  let account = query
  if (query !== 'default' && query !== 'system') {
    const { result } = await ctx.client.call<CodexChatAccounts>('accounts.listForChat', {
      sessionId
    })
    account = resolveSavedAccountId(
      'Codex',
      getManagedAccountLookupNames(result.accounts.accounts),
      query
    )
  }
  const response = await ctx.client.call<CodexChatAccountSelection>('accounts.selectForChat', {
    sessionId,
    account
  })
  printResult(
    response,
    ctx.json,
    ({ sessionId: id, accountLabel, followsHost, alreadySelected, runningAccountLabel }) =>
      [
        `Chat ${id} ${alreadySelected ? 'already uses' : 'uses'} ${followsHost ? 'the default: ' : ''}${accountLabel}.`,
        ...(runningAccountLabel && runningAccountLabel !== accountLabel
          ? [`A running turn finishes on ${runningAccountLabel} first.`]
          : [])
      ].join('\n')
  )
}
