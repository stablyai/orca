import { expect, it } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { deletionDoubt } from './account-deletion-messages'

const doubt = (errorCode?: string) =>
  deletionDoubt({ status: 'failed', error: 'x', ...(errorCode ? { errorCode } : {}) }, translate)

it('never says nothing was deleted when the request may have arrived', () => {
  // A timeout after the request left, a broken-off call, a locked account, a code this app does not know.
  for (const code of ['unknown_outcome', undefined, 'already_frozen', 'upstream_error']) {
    expect(doubt(code)).not.toBeNull()
  }
  for (const code of ['email_mismatch', 'rate_limited', 'reconnect_required', 'unconfigured']) {
    expect(doubt(code)).toBeNull()
  }
})
