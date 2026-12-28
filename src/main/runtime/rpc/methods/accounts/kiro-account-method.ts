import { readKiroAccountStatus } from '../../../../kiro/kiro-account-status'
import { defineMethod, notShared } from '../../core'

export const KIRO_ACCOUNT_METHOD = defineMethod({
  name: 'accounts.kiroStatus',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: (_, { runtime, signal }) => readKiroAccountStatus(runtime, signal)
})
