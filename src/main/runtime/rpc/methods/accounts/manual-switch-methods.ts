import { desktopSelection } from '../../../../providers/accounts/host-account-mutation-queue'
import { defineMethod, type RpcContext, notShared } from '../../core'
import * as params from '#shared/rpc-contract/accounts/accounts-params'
export function desktop({ caller, callerScope, clientKind, plugin }: RpcContext) {
  if (
    plugin ||
    clientKind === 'mobile' ||
    callerScope?.kind === 'mobile' ||
    callerScope?.kind === 'bot-share' ||
    (callerScope?.kind === 'runtime-paired' && callerScope.browser)
  ) {
    return
  }
  if (caller?.kind === 'desktop') {
    return 'desktop'
  }
  if (caller?.kind === 'paired-device' && !caller.agent && clientKind === 'runtime') {
    return `paired:${caller.deviceId}`
  }
  return undefined
}

export const ACCOUNT_SELECTION_METHODS = [
  defineMethod({
    name: 'accounts.selectClaude',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: params.SelectClaudeAccountParams,
    handler: async ({ accountId, limitedChat, ...options }, ctx) =>
      desktopSelection(
        ctx.runtime.parts.host.accounts.selectClaude(accountId, options),
        accountId,
        limitedChat && (ctx.clientKind === 'mobile' || ctx.callerScope?.kind === 'mobile')
          ? 'mobile'
          : options.movesRunningSessions || options.asksToMove
            ? desktop(ctx)
            : undefined,
        limitedChat
      )
  }),
  defineMethod({
    // Use a distinct RPC: old hosts strip unknown target fields and could otherwise clear the host slot.
    name: 'accounts.selectCodexForTarget',
    ...notShared('accounts-admin'),
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: params.SelectCodexAccountForTargetParams,
    handler: async (params, ctx) =>
      desktopSelection(
        ctx.runtime.parts.host.accounts.selectCodexForTarget(params.accountId, params.target),
        params.accountId,
        params.target.runtime === 'host' ? desktop(ctx) : undefined
      )
  })
]
