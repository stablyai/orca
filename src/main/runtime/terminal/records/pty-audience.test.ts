// The owner's side hears a terminal only when it is known to be the owner's: an unknown one (no
// record yet, an id minted in no workspace) may be a teammate's, so it reaches no owner surface.
import { expect, it } from 'vitest'
import { isOwnerPty, isTeammatePty } from './pty-audience'

it('takes a terminal as the owner’s only when its record or minted id says so', () => {
  const own = 'person:f-1:bot-1:usr_mate'
  expect(isOwnerPty('folder:f-1@@serve-1')).toBe(true)
  expect(isOwnerPty(`${own}@@serve-2`)).toBe(false)
  // Unknown: neither the owner's nor known to be a teammate's.
  expect([isOwnerPty('ssh:relay-7'), isTeammatePty('ssh:relay-7')]).toEqual([false, false])
  // A record decides over the id it was minted with.
  expect(isOwnerPty('ssh:relay-7', { worktreeId: 'folder:f-1' })).toBe(true)
  expect(isOwnerPty('folder:f-1@@serve-3', { worktreeId: own })).toBe(false)
})
