import {
  ACCOUNT_ROSTER_IMPORT_METHOD,
  AccountRosterImportV1ParamsSchema,
  fitsRosterPayloadLimit,
  type AccountRosterImportV1Result
} from '../../../../../shared/rpc-contract/accounts/account-roster-import-params'
import {
  mergeAccountRosterImportV1,
  type AccountRosterMergeDeps
} from '../../../../providers/accounts/account-roster-merge'
import { defineMethod, notShared, type RpcContext } from '../../core'

/** Paired owner-only target RPC method for v1 roster import; not registered in production until the consumer ships. */
export function createAccountRosterImportMethod(
  resolveDeps: () => AccountRosterMergeDeps,
  options: { isSealedRequest: (context: RpcContext) => boolean }
) {
  return defineMethod({
    name: ACCOUNT_ROSTER_IMPORT_METHOD,
    ...notShared('accounts-admin'),
    params: AccountRosterImportV1ParamsSchema,
    handler: async (params, ctx): Promise<AccountRosterImportV1Result> => {
      if (
        ctx.clientKind === 'mobile' ||
        ctx.caller?.kind !== 'paired-device' ||
        ctx.caller.agent === true ||
        ctx.plugin ||
        ctx.callerScope ||
        ctx.orchestrationCaller !== undefined
      ) {
        throw new Error('Only the owning paired Orca desktop can copy accounts to this host.')
      }
      if (!options?.isSealedRequest?.(ctx)) {
        throw new Error('Account copy requires an encrypted paired connection.')
      }
      if (!fitsRosterPayloadLimit(params)) {
        throw new Error('The account copy request exceeds the maximum allowed size.')
      }
      return mergeAccountRosterImportV1(params, resolveDeps())
    }
  })
}
