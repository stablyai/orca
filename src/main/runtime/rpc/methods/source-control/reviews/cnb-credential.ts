import { CnbSaveReviewTokenParams } from '../../../../../../shared/rpc-contract/source-control/cnb-credential-params'
import {
  clearHostCnbReviewToken,
  saveHostCnbReviewToken
} from '../../../../../host/cnb-review-credential'
import { defineMethod, notShared } from '../../../core'

export const CNB_CREDENTIAL_METHODS = [
  defineMethod({
    name: 'cnb.saveReviewToken',
    ...notShared('accounts-admin'),
    params: CnbSaveReviewTokenParams,
    handler: async ({ token }) => {
      await saveHostCnbReviewToken(token)
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'cnb.clearReviewToken',
    ...notShared('accounts-admin'),
    params: null,
    handler: async () => {
      await clearHostCnbReviewToken()
      return { ok: true as const }
    }
  })
] as const
