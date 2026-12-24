import { AddClaudeSetupTokenParams } from '../../../../../shared/rpc-contract/accounts/accounts-params'
import { defineMethod, notShared } from '../../core'

/** Local only: the token must not cross a paired connection. */
export const CLAUDE_SETUP_TOKEN_METHOD = defineMethod({
  name: 'accounts.addClaudeSetupToken',
  ...notShared('accounts-admin'),
  params: AddClaudeSetupTokenParams,
  handler: async ({ label, token }, { runtime, clientKind }) => {
    if (clientKind !== undefined) {
      throw new Error('Add a Claude setup token on the Orca execution host.')
    }
    return runtime.addClaudeSetupTokenAccount(label, token)
  }
})
