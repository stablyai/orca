import { desktopSelection } from '../../../../providers/accounts/host-account-mutation-queue'
import { defineMethod, type RpcContext, notShared } from '../../core'
import {
  SelectAccountParams,
  SelectClaudeAccountParams,
  SelectCodexAccountForTargetParams
} from '../../../../../shared/rpc-contract/accounts/accounts-params'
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
    params: SelectClaudeAccountParams,
    handler: async ({ accountId, ...options }, ctx) =>
      desktopSelection(
        ctx.runtime.selectClaudeAccount(accountId, options),
        accountId,
        options.movesRunningSessions ? desktop(ctx) : undefined
      )
  }),
  defineMethod({
    name: 'accounts.selectCodex',
    ...notShared('accounts-admin'),
    params: SelectAccountParams,
    handler: async (params, ctx) =>
      desktopSelection(
        ctx.runtime.selectCodexAccount(params.accountId),
        params.accountId,
        desktop(ctx)
      )
  }),
  defineMethod({
    // Use a distinct RPC: old hosts strip unknown target fields and could otherwise clear the host slot.
    name: 'accounts.selectCodexForTarget',
    ...notShared('accounts-admin'),
    params: SelectCodexAccountForTargetParams,
    handler: async (params, ctx) =>
      desktopSelection(
        ctx.runtime.selectCodexAccountForTarget(params.accountId, params.target),
        params.accountId,
        params.target.runtime === 'host' ? desktop(ctx) : undefined
      )
  })
]
