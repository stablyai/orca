import { expect, it } from 'vitest'
import { CodexSharedServerLeaseSet } from './codex-shared-server-lease-set'

it("knows a chat's other leases through a rejoin, a repeated removal and the server's exit", () => {
  const leases = new CodexSharedServerLeaseSet<{ sessionId: string | null }>()
  const leaving = { sessionId: 'a' }
  const joining = { sessionId: 'a' }
  leases.add({ sessionId: 'b' }).add({ sessionId: null })
  expect(leases.hasSession('a')).toBe(false)

  leases.add(leaving)
  expect(leases.hasSession('a')).toBe(true)
  expect(leases.hasSession('a', leaving)).toBe(false)
  // Not reserved yet: the lease being asked for doesn't hide the one that is.
  expect(leases.hasSession('a', joining)).toBe(true)

  leases.add(joining)
  expect(leases.hasSession('a', joining)).toBe(true)
  // A release removes its lease more than once; the chat's new lease must still be seen.
  leases.delete(leaving)
  leases.delete(leaving)
  expect(leases.hasSession('a')).toBe(true)
  expect(leases.hasSession('a', joining)).toBe(false)

  leases.clear()
  expect(leases.hasSession('a')).toBe(false)
  expect(leases.hasSession('b')).toBe(false)
})
