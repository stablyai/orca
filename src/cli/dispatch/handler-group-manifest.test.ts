import { describe, expect, it } from 'vitest'
import { COMMAND_SPECS } from '../specs'
import { HANDLER_COMMAND_KEYS } from './dispatch'
import { HANDLER_GROUPS } from './handler-group-manifest'

describe('CLI handler group manifest', () => {
  it('routes every command spec to a group that exports exactly its declared keys', async () => {
    const unrouted = COMMAND_SPECS.map((spec) => spec.path.join(' ')).filter(
      (key) => !HANDLER_COMMAND_KEYS.has(key)
    )
    expect(unrouted).toEqual([])
    for (const group of HANDLER_GROUPS) {
      const exported = Object.keys(await group.load())
      expect(exported.toSorted(), group.name).toEqual(group.keys.toSorted())
    }
  })
})
