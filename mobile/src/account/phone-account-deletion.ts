import type { PhoneAccount } from './phone-account'

const NOT_YET = 'unconfigured'

/** The phone can't delete an account yet; that comes in its own change, before sign-in opens. */
export const noAccountDeletion: Pick<PhoneAccount, 'previewDeletion' | 'startDeletion'> = {
  previewDeletion: async () => ({ status: NOT_YET }),
  startDeletion: async () => ({ status: 'failed', error: NOT_YET, errorCode: NOT_YET })
}
