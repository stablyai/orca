import {
  ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
  type AntigravityAccountSelectResult,
  type AntigravityAccountState,
  type AntigravityAccountTarget
} from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import { ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatAntigravityAccounts } from './account-list-format'
import { printAccountSelectResult } from './account-selection'
import { getWslAccountTarget } from './account-wsl-location'

async function supportsAntigravityAccounts({ client }: HandlerContext): Promise<boolean> {
  const status = await client.call<RuntimeStatus>('status.get')
  return status.result.capabilities?.includes(ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY) ?? false
}

function antigravityTarget(cwd: string): AntigravityAccountTarget {
  return getWslAccountTarget(cwd) ?? { runtime: 'host' }
}

function formatAntigravitySelection(state: AntigravityAccountSelectResult): string {
  const roster = formatAntigravityAccounts(state)
  if (!state.runningSessions) {
    return roster
  }
  const { notMoved, restarting, fresh = 0 } = state.runningSessions
  const lines = [roster]
  if (notMoved > 0) {
    lines.push(
      notMoved === 1
        ? '1 running terminal stayed on its previous account.'
        : `${notMoved} running terminals stayed on their previous account.`
    )
  }
  if (restarting > 0) {
    lines.push(
      restarting === 1
        ? '1 terminal restart was queued.'
        : `${restarting} terminal restarts were queued.`
    )
  }
  if (fresh > 0) {
    lines.push(
      fresh === 1
        ? '1 of the queued restarts is set to start a new conversation.'
        : `${fresh} of the queued restarts are set to start new conversations.`
    )
  }
  return lines.join('\n')
}

export function antigravityAccounts(ctx: HandlerContext) {
  const { client, cwd, json } = ctx
  const target = antigravityTarget(cwd)
  const read = async () => {
    if (!(await supportsAntigravityAccounts(ctx))) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update or restart this Orca host to manage Antigravity accounts.'
      )
    }
    return client.call<AntigravityAccountState>('accounts.antigravityList', target)
  }
  // Selecting or removing reads agy's login, which may wait on a macOS keychain dialog.
  const timeoutMs = ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS
  return {
    label: 'Antigravity',
    // Why: the native `agy` login is always one of the saved accounts; there is no
    // separate system sign-in to fall back to.
    hasSystemDefault: false,
    choices: async () =>
      (await read()).result.accounts.map((account) => ({
        id: account.id,
        names: [account.email, account.displayName, account.subject]
      })),
    list: async () => printResult(await read(), json, formatAntigravityAccounts),
    select: async (accountId: string | null) => {
      if (accountId === null) {
        throw new RuntimeClientError('invalid_argument', 'Antigravity has no system default.')
      }
      let response
      try {
        response = await client.call<AntigravityAccountSelectResult>(
          'accounts.antigravitySelect',
          { target, accountId, manualSwitchMode: 'cli' },
          { timeoutMs }
        )
      } catch (error) {
        // Older hosts reject manualSwitchMode via .strict(); fall back to legacy params.
        if (error instanceof RuntimeClientError && error.code === 'invalid_params') {
          response = await client.call<AntigravityAccountSelectResult>(
            'accounts.antigravitySelect',
            { target, accountId },
            { timeoutMs }
          )
        } else {
          throw error
        }
      }
      printAccountSelectResult(response, json, formatAntigravitySelection)
    },
    remove: async (accountId: string) =>
      printResult(
        await client.call<AntigravityAccountState>(
          'accounts.antigravityRemove',
          { target, accountId },
          { timeoutMs }
        ),
        json,
        formatAntigravityAccounts
      )
  }
}

/** The Antigravity block for the full `orca account list`, or null on a host that cannot read it. */
export async function readAntigravityAccountsForList(
  ctx: HandlerContext
): Promise<AntigravityAccountState | null> {
  if (!(await supportsAntigravityAccounts(ctx))) {
    return null
  }
  // Why: a host can advertise the capability yet have no native credential adapter
  // (Linux Secret Service today). The overview must still show every other provider;
  // `orca account list --agent antigravity` keeps reporting the reason.
  try {
    const response = await ctx.client.call<AntigravityAccountState>(
      'accounts.antigravityList',
      antigravityTarget(ctx.cwd)
    )
    return response.result
  } catch {
    return null
  }
}
