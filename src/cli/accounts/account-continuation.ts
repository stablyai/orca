import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  LimitedAgentSwitch,
  SwitchProvider
} from '../../shared/agent-accounts/usage-limited-switch'
import { printResult } from '../output/command-result-output'
import { errorMessage } from '../../shared/errors/error-message'

export type ContinueOutcome = { action: 'none' | 'requested'; requested: number }
export type SelectionOutput = { response: RuntimeRpcSuccess<unknown>; text: string }

export const isContinueProvider = (agent: string): agent is SwitchProvider =>
  agent === 'claude' || agent === 'codex' || agent === 'antigravity'

export function continuationError(error: unknown): { code: string; message: string } {
  return {
    code: error instanceof RuntimeClientError ? error.code : 'unknown',
    message: `Account selected, but continuation was not requested: ${errorMessage(error)}`
  }
}

/** Ask the host to resume open sessions it paused at a usage limit on `accountId`. */
export async function continueLimitedAgents(
  ctx: HandlerContext,
  provider: SwitchProvider,
  accountId: string | null
): Promise<ContinueOutcome> {
  let listed: RuntimeRpcSuccess<LimitedAgentSwitch>
  try {
    listed = await ctx.client.call<LimitedAgentSwitch>('accounts.usageLimitedAgents', {
      provider,
      accountId
    })
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      (error.code === 'method_not_found' || error.code === 'method_not_supported')
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update or restart this Orca host to continue usage-limited agents from the CLI.'
      )
    }
    throw error
  }
  const cutIds = listed.result.agents.filter((agent) => agent.eligible).map((agent) => agent.cutId)
  if (listed.result.action !== 'offer' || cutIds.length === 0) {
    return { action: 'none', requested: 0 }
  }
  await ctx.client.call<LimitedAgentSwitch>('accounts.continueLimitedAgents', {
    provider,
    accountId,
    switchedAt: listed.result.switchedAt,
    cutIds
  })
  return { action: 'requested', requested: cutIds.length }
}

/** Print one selection result, adding the continuation outcome when one was requested. */
export async function printAccountSelection(
  ctx: HandlerContext,
  selection: SelectionOutput,
  continuation?: { provider: SwitchProvider; accountId: string | null }
): Promise<void> {
  if (!continuation) {
    printResult(selection.response, ctx.json, () => selection.text)
    return
  }
  try {
    const outcome = await continueLimitedAgents(ctx, continuation.provider, continuation.accountId)
    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            ...selection.response,
            result: { selection: selection.response.result, continuation: outcome }
          },
          null,
          2
        )
      )
      return
    }
    printResult(selection.response, false, () => selection.text)
    if (outcome.action === 'requested') {
      console.log(
        outcome.requested === 1
          ? 'Asked Orca to continue 1 usage-limited agent on the selected account.'
          : `Asked Orca to continue ${outcome.requested} usage-limited agents on the selected account.`
      )
    }
  } catch (error) {
    const failure = continuationError(error)
    if (ctx.json) {
      console.log(
        JSON.stringify(
          {
            ...selection.response,
            result: { selection: selection.response.result, continuation: { error: failure } }
          },
          null,
          2
        )
      )
      process.exitCode = 1
      return
    }
    printResult(selection.response, false, () => selection.text)
    throw new RuntimeClientError(failure.code, failure.message)
  }
}
