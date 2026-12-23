import { afterEach, expect, it } from 'vitest'
import {
  clearWebSessionFocusIntentIfMatches,
  peekWebSessionFocusIntent,
  recordWebSessionFocusIntent,
  resetWebSessionFocusIntentForTests
} from './web-session-focus-intent'

afterEach(resetWebSessionFocusIntentForTests)

it('keeps a newer recovery selection when an ordinary activation of the same tab fails', () => {
  const owner = { environmentId: 'host', pairingRevision: 1 }
  const current = () => true
  recordWebSessionFocusIntent(owner, 'wt', 'tab')
  recordWebSessionFocusIntent(owner, 'wt', 'tab', 'leaf', undefined, undefined, current)
  clearWebSessionFocusIntentIfMatches(owner, 'wt', 'tab')
  expect(peekWebSessionFocusIntent(owner, 'wt')?.leafId).toBe('leaf')
  clearWebSessionFocusIntentIfMatches(owner, 'wt', 'tab', 'leaf', current)
  expect(peekWebSessionFocusIntent(owner, 'wt')).toBeNull()
})
