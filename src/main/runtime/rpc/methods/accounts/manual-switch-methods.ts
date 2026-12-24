import { manualSwitch } from '../../../agent-session/installation/manual-switch-offer'
import { usageLimitedAgents } from '../../../agent-session/installation/manual-switch-limited-agents'
import { defineMethod, type RpcContext, notShared } from '../../core'
import {
  UsageLimitedAgentsParams,
  ContinueLimitedAgentsParams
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

export const MANUAL_SWITCH_METHODS = [
  defineMethod({
    name: 'accounts.usageLimitedAgents',
    ...notShared('accounts-admin'),
    params: UsageLimitedAgentsParams,
    handler: (params, ctx) =>
      'version' in params
        ? manualSwitch(ctx.runtime, desktop(ctx), params)
        : usageLimitedAgents(ctx.runtime, params)
  }),
  defineMethod({
    name: 'accounts.continueLimitedAgents',
    ...notShared('accounts-admin'),
    params: ContinueLimitedAgentsParams,
    handler: (params, ctx) =>
      'version' in params
        ? manualSwitch(ctx.runtime, desktop(ctx), params)
        : usageLimitedAgents(ctx.runtime, params, params)
  })
]
