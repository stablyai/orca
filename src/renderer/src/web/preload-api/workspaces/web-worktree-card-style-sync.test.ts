import { afterEach, expect, it } from 'vitest'
import { webRuntimeState } from '../../runtime/client/web-runtime-session'
import { read, updates } from './web-worktree-card-style-sync'

afterEach(() => {
  webRuntimeState.worktreeCardSingleLineRuntimeEnvironmentId = null
})

// An older host rejects the whole settings.update when it holds a key it doesn't know.
it('sends single-line cards only to the host that advertised the setting', () => {
  const patch = { worktreeCardSingleLine: true, compactWorktreeCards: false }

  expect(read({ worktreeCardSingleLine: false }, 'current', true)).toMatchObject({
    worktreeCardSingleLine: false
  })
  expect(updates(patch, 'current')).toEqual(patch)
  expect(updates(patch, 'other')).toEqual({ compactWorktreeCards: false })

  // A late reply from a host no longer in use changes nothing.
  expect(read({ worktreeCardSingleLine: true }, 'other', false)).toEqual({})
  expect(updates(patch, 'current')).toEqual(patch)

  expect(read({ compactWorktreeCards: true }, 'older', true)).not.toHaveProperty(
    'worktreeCardSingleLine'
  )
  expect(updates(patch, 'older')).toEqual({ compactWorktreeCards: false })
  expect(updates(patch, 'current')).toEqual({ compactWorktreeCards: false })
})
