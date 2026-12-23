// The admin-failures alert counts every admin label outside ADMIN_SUCCESS_LABELS: the read-only
// answers (verify, inspect, list-hosts) and the index backfill's must not page during a census.
import { describe, expect, it } from 'vitest'
import { ADMIN_SUCCESS_LABELS, SQL } from '../src/alerts-rules'

describe('admin success labels', () => {
  it('count every census, backfill and verify answer as success', () => {
    for (const label of [
      'verify:verified', 'verify:none', 'verify:not_here',
      'inspect:assigned', 'inspect:none',
      'list-hosts:200', 'index-host:indexed', 'erase-user-index:erased'
    ]) {
      expect(ADMIN_SUCCESS_LABELS).toContain(label)
      expect(SQL('d', 15, 0)).toContain(`'${label}'`)
    }
  })

  it('still count replays, refusals and bad statuses as failures', () => {
    for (const label of ['inspect:replay', 'inspect:jti_full', 'list-hosts:replay', 'index-host:replay', 'inspect:401', 'list-hosts:400', 'assign:stale']) {
      expect(ADMIN_SUCCESS_LABELS).not.toContain(label)
    }
  })
})
