import { vi } from 'vitest'
import { rig } from '../../../native-chat/agent-session-wire/host/structured-agent-session-manual-account-move.test-fixture'
export function holdOtherMoves(id: string) {
  const get = rig.store.getRecord.bind(rig.store)
  const record = get(id)!
  const others = Array.from({ length: 11 }, (_, i) => `idle-${i}`)
  vi.spyOn(rig.store, 'listVisibleSessionIds').mockReturnValue([...others, id])
  vi.spyOn(rig.store, 'isSessionTabVisible').mockReturnValue(true)
  vi.spyOn(rig.store, 'getRecord').mockImplementation((key) =>
    others.includes(key)
      ? {
          ...record,
          sessionId: key,
          lease: { ...record.lease, claimStatus: 'released', ownerProcess: null }
        }
      : get(key)
  )
  const gate = Promise.withResolvers<void>()
  const move = rig.host.moveAccount
  const moved: string[] = []
  vi.spyOn(rig.host, 'moveAccount').mockImplementation(async (input) => {
    if (input.record.sessionId === id) {
      return move(input)
    }
    moved.push(input.record.sessionId)
    await gate.promise
    return { outcome: 'assigned' }
  })
  return { gate, moved, others }
}
