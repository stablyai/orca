import { expect, it } from 'vitest'
import type { PtyListedSession } from '../../../../../../shared/terminal/pty/lifecycle/pty-listed-session'
import {
  reconcileResourceSessionListing,
  type ListedIncarnations
} from './resource-session-inventory'

const session = (heldByOtherWindow?: true): PtyListedSession => ({
  id: 'pty-1',
  incarnationId: 'inc-1',
  cwd: '/',
  title: 'zsh',
  agentOwnership: 'absent',
  ...(heldByOtherWindow ? { heldByOtherWindow } : {})
})

it('publishes a listing whose only change is which window holds a session', () => {
  const incarnations: ListedIncarnations = new Map()
  let listing = 0
  const reconcile = (next: PtyListedSession, previous: ReadonlyMap<string, PtyListedSession>) =>
    reconcileResourceSessionListing([next], previous, incarnations, ++listing, new Set(), {
      compareExisting: true,
      trackRemovals: false
    })

  const first = reconcile(session(), new Map())
  const moved = reconcile(session(true), first.deduped)
  expect(moved.unchanged).toBe(false)
  expect(reconcile(session(true), moved.deduped).unchanged).toBe(true)
  expect(reconcile(session(), moved.deduped).unchanged).toBe(false)
})
