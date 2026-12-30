import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../callers/rpc-caller-identity'
import type { OrcaServerSignIn } from '../../../orca-profiles/orca-server-sign-in'
import { resolveOrcaServerSignIn } from '../../../orca-profiles/orca-server-sign-in-slot'
import {
  OrcaAccountSelectOrgParams,
  OrcaAccountSignInCompleteParams,
  OrcaAccountSignInFlowParams,
  OrcaAccountSignInStartParams,
  OrcaAccountSignInWaitParams,
  OrcaAccountUnsubscribeParams
} from '#shared/rpc-contract/orca-account-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Per-process counter: same-millisecond subscriptions must not evict each other's cleanup.
let subscriptionSeq = 0

async function server(): Promise<OrcaServerSignIn> {
  const installed = await resolveOrcaServerSignIn()
  if (!installed) {
    throw new Error('Signing in to Orca is not available on this host. Update Orca on it.')
  }
  return installed
}

function flowOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign this host in.')
  }
  return rpcCallerOperationKey(caller)
}

// `workspace`: anyone who can run commands here could run the sign-in in a terminal anyway.
export const ORCA_ACCOUNT_METHODS = [
  defineMethod({
    name: 'orcaAccount.status',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['orcaAccount.status']> => (await server()).status()
  }),
  defineMethod({
    name: 'orcaAccount.signIn.start',
    permission: 'workspace',
    share: 'not-shared',
    // A phone signs in the host it names; that needs the same power as running commands there.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountSignInStartParams,
    handler: async (
      { switchAccount, approveInBrowser },
      ctx
    ): Promise<RpcResultByMethod['orcaAccount.signIn.start']> =>
      (await server()).startSignIn(flowOwner(ctx), switchAccount ? 'switch-account' : 'sign-in', {
        approveInBrowser
      })
  }),
  defineMethod({
    name: 'orcaAccount.signIn.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountSignInWaitParams,
    handler: async (
      { flowId, afterRevision },
      ctx
    ): Promise<RpcResultByMethod['orcaAccount.signIn.wait']> =>
      (await server()).waitSignIn(flowOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'orcaAccount.signIn.complete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountSignInCompleteParams,
    handler: async ({ flowId, code, state, redirectUri }, ctx) =>
      (await server()).completeSignIn(flowOwner(ctx), flowId, { code, state, redirectUri })
  }),
  defineMethod({
    name: 'orcaAccount.signIn.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountSignInFlowParams,
    handler: async ({ flowId }, ctx): Promise<RpcResultByMethod['orcaAccount.signIn.cancel']> =>
      (await server()).cancelSignIn(flowOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'orcaAccount.selectOrg',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountSelectOrgParams,
    handler: async ({ orgId }): Promise<RpcResultByMethod['orcaAccount.selectOrg']> =>
      (await server()).selectOrg(orgId)
  }),
  defineMethod({
    name: 'orcaAccount.signOut',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async (): Promise<RpcResultByMethod['orcaAccount.signOut']> =>
      (await server()).signOut()
  }),
  defineStreamingMethod({
    name: 'orcaAccount.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime, connectionId }, emit) => {
      const account = await server()
      await new Promise<void>((resolve) => {
        const unsubscribe = account.onChanged((status) => emit({ type: 'status', status }))
        const subscriptionId = `orca-account-${connectionId ?? 'inproc'}-${++subscriptionSeq}`
        runtime.parts.events.subscriptions.register(
          subscriptionId,
          () => {
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        emit({ type: 'ready', subscriptionId, status: account.status() })
      })
    }
  }),
  defineMethod({
    name: 'orcaAccount.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: OrcaAccountUnsubscribeParams,
    handler: async ({ subscriptionId }, { runtime }) => {
      runtime.parts.events.subscriptions.cleanup(subscriptionId)
      return { unsubscribed: true }
    }
  })
]
