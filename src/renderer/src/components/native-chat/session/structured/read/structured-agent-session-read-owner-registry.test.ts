import { afterEach, describe, expect, it } from 'vitest'
import type { StructuredAgentSessionReadOwner } from './structured-agent-session-read-owner-contract'
import {
  adoptStructuredReadOwner,
  forgetStructuredReadOwner,
  getOrCreateStructuredReadOwner,
  KEPT_RELEASED_READ_OWNERS,
  resetStructuredAgentSessionReadOwnersForTests,
  retireStructuredAgentSessionReadOwner
} from './structured-agent-session-read-owner-registry'

const fakeOwner = (): StructuredAgentSessionReadOwner =>
  ({ dispose: () => {} }) as unknown as StructuredAgentSessionReadOwner

const release = (key: string): StructuredAgentSessionReadOwner => {
  const owner = getOrCreateStructuredReadOwner(key, fakeOwner)
  forgetStructuredReadOwner(key, owner, true)
  return owner
}
const isKept = (key: string, owner: StructuredAgentSessionReadOwner): boolean =>
  getOrCreateStructuredReadOwner(key, fakeOwner) === owner

describe('released read owners', () => {
  afterEach(() => resetStructuredAgentSessionReadOwnersForTests())

  it('keeps only the newest released owners, however many chats were released', () => {
    const released = Array.from(
      { length: 50 },
      (_, index) => [`local:s${index}`, release(`local:s${index}`)] as const
    )
    const kept = released.filter(([key, owner]) => isKept(key, owner)).map(([key]) => key)
    expect(kept).toEqual(released.slice(-KEPT_RELEASED_READ_OWNERS).map(([key]) => key))
  })

  it('a reopened owner leaves the kept set, so newer releases never evict it while held', () => {
    const held = release('local:held')
    adoptStructuredReadOwner('local:held', held)
    for (let index = 0; index < KEPT_RELEASED_READ_OWNERS * 2; index++) {
      release(`local:other${index}`)
    }
    expect(isKept('local:held', held)).toBe(true)
  })

  it('a closed chat and an owner with nothing to show are not kept', () => {
    const closed = release('local:closed')
    retireStructuredAgentSessionReadOwner('closed', { kind: 'local' } as never)
    expect(isKept('local:closed', closed)).toBe(false)
    const empty = getOrCreateStructuredReadOwner('local:empty', fakeOwner)
    forgetStructuredReadOwner('local:empty', empty)
    expect(isKept('local:empty', empty)).toBe(false)
  })
})
