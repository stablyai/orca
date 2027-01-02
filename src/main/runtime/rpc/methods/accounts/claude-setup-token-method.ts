import { AddClaudeSetupTokenParams } from '#shared/rpc-contract/accounts/accounts-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, notShared } from '../../core'

/** Local only: the token must not cross a paired connection. */
export const CLAUDE_SETUP_TOKEN_METHOD = defineMethod({
  name: 'accounts.addClaudeSetupToken',
  ...notShared('accounts-admin'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: AddClaudeSetupTokenParams,
  handler: async (
    { label, token },
    { runtime, clientKind }
  ): Promise<RpcResultByMethod['accounts.addClaudeSetupToken']> => {
    if (clientKind !== undefined) {
      throw new Error('Add a Claude setup token on the Orca execution host.')
    }
    return runtime.parts.host.accounts.addClaudeSetupToken(label, token)
  }
})
